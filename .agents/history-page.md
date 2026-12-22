# Chrome 历史记录页面模块

## 职责与入口

- Manifest V3 扩展覆盖 `chrome://history/`；`manifest.json` 注册 `history.html`，`background.js` 点击扩展图标打开历史页
- 页面使用原生 HTML、CSS、JavaScript，无第三方依赖和构建步骤；`history.html` 定义页面骨架，`history.js` 处理数据和动态记录行，`styles.css` 管理样式
- `manifest.json` 要求 Chrome 115+，声明 `history`、`favicon`、`storage` 和主机权限 `<all_urls>`。模块型 Service Worker `background.js` 负责截图调度和删除同步，与 `history.js` 共用 `snapshot.js` 读写快照

## 公共能力与复用

- 时间视图和域名视图共用 `createHistoryRows`、`createHistoryRow`，新增行内展示或交互应在此接入；域名按 hostname 分组，进入域名视图会清空展开状态，见 `history.js`
- 日期悬浮提示和日期下方的相对时间共用 `history.js` 的 `formatRecentTime(elapsedMilliseconds)`，由调用方计算时间差。单位向下取整，不足 1 小时显示“分秒前”，满 1 小时显示“时分前”，满 24 小时显示“天时前”
- `appendHistoryItems` 统一渲染一个时间分段，内部复用时间列表或域名分组；`renderHistory` 先显示当前范围结果，再逐段插入 `.history-search__divider` 和补充记录，两种视图均保留分段，见 `history.js`、`styles.css`。`renderHistory` 已调用 `renderSelectionState`，无需再刷新一次选择状态
- `formatUrlForDisplay` 统一提供列表文本、完整地址悬浮提示、`matchesHistoryQuery` 搜索匹配及 `setUrlDifferences` 差异比较所用的解码 URL；打开、复制、选择和删除始终使用原始 URL。`createFavicon`、`getFaviconUrl` 使用扩展 `/_favicon/`，不请求外部图标服务，见 `history.js`
- `appendHighlightedText` 统一处理搜索命中与 URL 差异。`getAdjacentTitleUrlDifferences` 只比较当前列表中连续且同标题的记录，以解码后 URL 的共同前后缀确定差异；无独有字符不制造空高亮，搜索蓝色优先于差异橙色，见 `history.js`、`styles.css`
- `createRowAction` 统一创建行内按钮，现有顺序为预览快照（有图时由 `createSnapshotButton` 创建）、复制、删除；反馈复用 `showToast`，见 `history.js`
- `snapshot.js` 写事务完成后通过 `snapshotChanges`（BroadcastChannel）通知历史页。`history.js` 的 `refreshSnapshots` 用 `getSnapshotSummary` 更新右下角统计及 `state.actionsByUrl` 中的预览按钮，不重新查询或重排历史列表。统计按全部图片的 `Blob.size` 求和，不受筛选影响，不含数据库开销

## 关键约定

### 历史查询与列表

- `formatUrlForDisplay` 使用 `decodeURIComponent` 对整个 URL 解码一次，既还原 UTF-8 中文，也还原 `encodeURIComponent` 编码的 JSON 参数中的冒号、逗号等符号；不要改回会保留 `%3A`、`%2C` 的 `decodeURI`。解码异常时返回原始 URL，不递归解码或解析 JWT，见 `history.js`
- `history.js` 的 `loadHistory`、`searchEarlierHistory` 和快捷删除统计统一传 `maxResults: ALL_RESULTS`（0），读取 Chrome 返回的全部匹配网址。不要省略参数或按列表条数截断。列表按 `lastVisitTime` 倒序，同一网址不逐次展示访问
- 列表保留当前查询结果，不监听 `onVisited`，再次访问网址不会使原记录移到顶部，也不会新增顶部记录，便于连续中键打开。页面初始化、切换日期范围及删除操作会重新查询；外部删除通过 `onVisitRemoved` 防抖刷新。因此删除也可能带入最新访问数据，见 `history.js` 的 `bindEvents`、`scheduleHistoryReload`
- `history.js` 的 `applyHistorySearch` 先过滤 `state.rangeItems`，`searchEarlierHistory` 再按 `history.html` 的 `[data-range]` 菜单顺序向前补查。选最近 7 天时依次补查最近 30 天、全部时间。补查用关键词作 API 的 `text`，再用 `matchesHistoryQuery` 匹配标题或解码 URL，忽略大小写
- `history.js` 的 `searchEarlierHistory` 以 `rangeEndTime` 固定查询基准，每段仅接受 `startTime <= lastVisitTime < endTime`，按原始 URL 去重。空段跳过并继续，失败保留已有结果。分割线直接用菜单的 `option.textContent`，不改写为区间文案
- `state.items` 是当前范围命中项与补充项依次拼接的总列表，计数、选择和删除均使用此列表；`searchSections` 只保存补充分段，`renderHistory` 依其条数从总列表分离当前范围部分。清空关键词会清空补充分段并恢复 `rangeItems`，不会把补充结果写入范围快照，见 `history.js`
- `requestId` 保护范围加载，`searchRequestId` 保护补充搜索；输入事件在防抖前立即使旧搜索失效，重新加载范围也使旧搜索失效。`isLoadingHistory` 阻止范围加载期间用旧快照启动搜索，加载成功后再应用最新关键词，见 `history.js` 的 `handleSearchInput`、`loadHistory`、`applyHistorySearch`
- 日期范围默认 `today`，从本地零点开始；数字范围为最近 N 个 24 小时，`all` 从时间戳 0 开始。`historyRange` 使用同源 `localStorage` 保存，初始化先恢复再查询，见 `history.js`
- `history.js` 的 `formatTime(timestamp)` 显示 `MM-DD HH:mm:ss 周几`，快捷删除用 `formatTime(timestamp, true)` 显示本地 `YYYY-MM-DD HH:mm:ss`。`createHistoryRow` 在日期 `span` 的 `mouseenter` 中按 `Date.now() - lastVisitTime` 更新 `title`
- 选择以 URL 为键；`chrome.history.deleteUrl` 删除该 URL 的全部访问记录，单条删除和批量删除均需确认。复制通过 `navigator.clipboard.writeText` 写入原始完整 URL，见 `history.js`
- `history.js` 的 `createHistoryRow` 用 `formatTime` 显示 `MM-DD HH:mm:ss 周几`。日期文字的独立 `span` 在每次 `mouseenter` 时计算 `Date.now() - lastVisitTime` 并设置原生 `title`，较早记录也可查看经过时长
- 日期下方的相对时间仅在访问发生于页面打开时的本地当天、且距打开时刻 0 至 12 小时内显示。它以脚本加载时固定的 `PAGE_OPEN_TIME` 为基准，搜索、切换视图和重新查询均沿用该基准，见 `history.js` 的 `createHistoryRow`
- 搜索框保留 `type="search"` 的原生清空行为；叉号通过 `::-webkit-search-cancel-button` 的 SVG 数据 URL 替换，不另加按钮或清空事件，见 `history.html`、`styles.css`

### 快捷删除

- `history.html` 的 `#quickDeleteDialog` 每次打开默认过去 15 分钟。统计按全局网址数，不受关键词、列表筛选或勾选影响。`history.js` 的 `confirmQuickDelete` 对指定时段用 `deleteRange(state.quickDeleteRange)`，沿用统计时的边界，不能复用会删除网址全部访问的 `deleteUrl`
- `getQuickDeleteRange` 的“最早”从当前最早一次访问起算 7 天、14 天或一个日历月，短月取月末，最晚截止统计时刻。重复访问会改变网址的最后访问时间，所以 `findFirstVisit` 按时间二分查询。有效结果在本次弹窗内复用，重新打开或收到 `onVisitRemoved` 时失效，见 `history.js`
- `updateQuickDelete` 用 `quickDeleteRequest` 丢弃过期结果。切换时立即清空可提交范围并禁用确认，前 200ms 用 `data-pending` 保持已有外观，避免短查询闪烁。零结果禁用确认，删除失败用 `#quickDeleteNotice` 保留统计和日期，见 `history.js`、`styles.css`
- 全部时间经二次确认后重新查网址数量，数量变化则更新统计并中止本次删除，一致才调用 `deleteAll()`。这里只核对数量，不比较网址集合。提交期间锁定选项和关闭入口，见 `history.js` 的 `confirmQuickDelete`、`bindEvents`

### 网页快照

- `background.js` 的 `tabs.onUpdated` 将加载、刷新和 URL 变化记为新访问。单页应用可能只变网址，已加载完成时也要重新调度。只处理非无痕 HTTP(S) 页面，`chrome.storage.session` 按标签页暂存待截图访问，供后台页激活及 Service Worker 休眠后补拍
- `scheduleCapture` 在加载完成且为所属窗口活动页后等待 **2 秒**。切走取消，切回未完成的访问重新计时，已完成的访问不重拍。按 `tab.active` 判断，不检查窗口焦点。截图前后由 `isCaptureTarget` 校验任务、窗口、标签状态和完整 URL，避免错存
- `background.js` 的 `captureViewport` 用 `captureVisibleTab` 静默截取可视区域 PNG，`OffscreenCanvas` 等比缩至最大宽度 1440px，按 `SNAPSHOT_ENCODING` 保存为 WebP（质量 0.85）。已有 JPEG 继续按 Blob 预览，不批量转码
- `snapshot.js` 的 IndexedDB `historySnapshots` / `snapshots` 以完整原始 URL（含查询参数和片段）为主键，跨天也只保留一张。新访问截图成功后覆盖，失败保留旧图。`background.js` 的 `captureSnapshot` 和 `snapshot.js` 的 `saveSnapshot` 写事务先后比较 `visitTime`，防止旧后台页晚激活或并发写入覆盖新图
- `snapshot.js` 保留 `captureTime` 索引，无数量上限或按时间淘汰。`background.js` 写前用 `history.getVisits` 确认仍有访问。清理依赖 `onVisitRemoved` 通知，`removeSnapshots` 按 `urls` 删除，`allHistory` 时清空。部分访问被删除但网址仍有记录时保留快照，未收到对应通知的图片可能继续占用空间

### 快照预览

- `history.html` 的 `#snapshotPreview` 顶栏依次显示网页标题和网址。标题取当前行 `.history-row__title.title`，缺失时沿用原始 URL，网址用 `formatUrlForDisplay` 解码。两行均单行省略，悬停显示全文，见 `history.js` 的 `createHistoryRow`、`toggleSnapshotPreview` 和 `styles.css`
- 左右箭头常驻顶栏左侧，首尾对应按钮置灰禁用。`history.js` 的 `getAdjacentSnapshots` 按当前视图的 DOM 顺序查找相邻的 `.row-action--preview`，跳过折叠分组和无图记录。`bindSnapshotControls` 触发目标行按钮，`refreshSnapshots` 增删按钮后同步更新翻页状态，当前快照被移除时关闭预览
- `history.js` 的 `handleKeyboardShortcut` 仅在预览可见时将左右方向键转给顶栏按钮，跳过搜索框和带修饰键的组合。翻页前仅对仍持有焦点的行内预览按钮调用 `blur()`，避免原记录出现黑色焦点圈
- `history.js` 的 `toggleSnapshotPreview` 在读库前更新目标按钮及翻页状态，读库、解码后都核对 `previewRequest`。`hideSnapshotPreview` 立即使请求失效，等淡出结束且窗口仍隐藏、图片 URL 未变才释放资源，避免闪白或误清快速重开的图片
- `history.js` 的 `bindSnapshotControls` 中滚轮以指针为中心缩放，加减按钮以可视区中心缩放，拖动图片平移。百分比和重置按钮共用 `fitSnapshot`，默认适应宽度且不放大原图。`styles.css` 隐藏图片滚动条，预览可见时锁定列表滚轮，图片缩放不改变窗体尺寸
- `history.js` 的 `bindPreviewHandle` 支持顶部栏拖动、右下角调整宽高，结束时将位置和尺寸写入 `localStorage.snapshotPreviewBounds`。`restorePreviewBounds` 默认与历史面板上沿对齐，恢复保存的布局时限制在当前视口内，浏览器缩小不会覆盖原布局

## 特别强调的写法

- `styles.css` 在 `html` 常驻 `scrollbar-gutter: stable`，弹窗打开只锁滚动，避免短列表横移。两种弹窗共用 150ms 淡入淡出和缩放，仅快捷删除的 `::backdrop` 使用 `--backdrop` 并同步淡入淡出
- `history.html` 的快捷删除时间项仅高亮，不加勾。底部只保留复用 `.selection-bar__action` 和 `#deleteIcon` 的确认按钮。外部点击由 `history.js` 的 `handleQuickDeleteOutsideClick` 按弹窗边界判断，内部留白不关闭
- 搜索框提示为“搜索历史记录”，通过 `history.html` 的原生 `autofocus` 在打开页面时自动聚焦；聚焦时保持浅灰背景，不添加蓝色边框或切换白底，避免与页面背景混在一起，见 `styles.css` 的 `.search-field`
- 日期下方的 `.history-row__recent-time` 只展示相对时间文字，悬浮提示由日期文字承载，见 `history.js` 的 `createHistoryRow`
- 保持接近 Chrome 原生历史页的紧凑浅色样式；搜索栏和记录列表共用 `styles.css` 的 `.history-main` 控制整体宽度；顶部工具栏保持普通文档流，URL 在标题下单行省略，通过 `title` 查看完整解码地址，不恢复已移除的头部、统计板块和额外操作入口，见 `history.html`、`styles.css`
- 扩展菜单及记录操作按钮的悬浮背景与图标高亮应成对设计：普通操作使用浅蓝背景和深蓝图标，预览图标悬浮时改用绿色描边 `#659b28`，危险操作使用浅红背景和深红图标，见 `styles.css`、`history.js`
