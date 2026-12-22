import { getSnapshot, removeSnapshots, saveSnapshot } from './snapshot.js'

const SNAPSHOT_MAX_WIDTH = 1440
const SNAPSHOT_ENCODING = { type: 'image/webp', quality: 0.85 }

// 每个窗口只能截图当前活动页，切换标签时使旧计时和进行中的截图失效
const captureTasks = new Map()

chrome.action.onClicked.addListener(function () {
  chrome.tabs.create({ url: 'chrome://history/' })
})

// 会话中只保留尚未截图的访问，后台标签激活时仍能取得原访问时间
function pendingVisitKey(tabId) {
  return `pendingVisit:${tabId}`
}

chrome.tabs.onUpdated.addListener(async function (tabId, change, tab) {
  if (tab.incognito) {
    return
  }
  if (change.status === 'loading' || change.url) {
    cancelCapture(tab.windowId, tabId)
    const key = pendingVisitKey(tabId)
    if (!/^https?:\/\//.test(tab.url)) {
      await chrome.storage.session.remove(key)
      return
    }
    await chrome.storage.session.set({ [key]: { url: tab.url, visitTime: Date.now() } })
  }
  // 单页应用切换路由时可能只更新网址，不再触发加载完成事件
  if (tab.active && tab.status === 'complete' && (change.status || change.url)) {
    scheduleCapture(tab)
  }
})

chrome.tabs.onActivated.addListener(async function ({ windowId, tabId }) {
  cancelCapture(windowId)
  try {
    const tab = await chrome.tabs.get(tabId)
    if (!tab.incognito && tab.active && tab.status === 'complete') {
      await scheduleCapture(tab)
    }
  } catch {
    // 标签页可能已关闭
  }
})

chrome.tabs.onRemoved.addListener(function (tabId, { windowId }) {
  cancelCapture(windowId, tabId)
  chrome.storage.session.remove(pendingVisitKey(tabId))
})

chrome.history.onVisitRemoved.addListener(async function (removed) {
  const urls = new Set(removed.urls)
  for (const [windowId, task] of captureTasks) {
    if (removed.allHistory || urls.has(task.url)) {
      cancelCapture(windowId)
    }
  }
  await removeSnapshots(removed)
  const session = await chrome.storage.session.get(null)
  const keys = Object.keys(session).filter(function (key) {
    return key.startsWith('pendingVisit:') && (removed.allHistory || urls.has(session[key].url))
  })
  await chrome.storage.session.remove(keys)
})

function cancelCapture(windowId, tabId) {
  const task = captureTasks.get(windowId)
  if (task && (tabId === undefined || task.tabId === tabId)) {
    clearTimeout(task.timer)
    captureTasks.delete(windowId)
  }
}

async function scheduleCapture(tab) {
  const { id, url, windowId } = tab
  if (!/^https?:\/\//.test(url)) {
    return
  }

  // 先登记任务，查询期间切换标签或跳转也能取消
  cancelCapture(windowId)
  const task = { tabId: id, url }
  captureTasks.set(windowId, task)
  const key = pendingVisitKey(id)
  let visit
  try {
    visit = (await chrome.storage.session.get(key))[key]
  } catch {
    if (captureTasks.get(windowId) === task) {
      captureTasks.delete(windowId)
    }
    return
  }
  if (captureTasks.get(windowId) !== task) {
    return
  }
  if (!visit || visit.url !== url) {
    captureTasks.delete(windowId)
    return
  }

  // 加载完成后连续活跃 2 秒，切回时重新计时
  task.timer = setTimeout(async function () {
    try {
      await captureSnapshot(windowId, task, visit.visitTime)
    } catch {
      // 标签关闭、站点限制或截图频率限制时静默跳过
    } finally {
      if (captureTasks.get(windowId) === task) {
        captureTasks.delete(windowId)
      }
    }
  }, 2000)
}

async function isCaptureTarget(windowId, task) {
  const tab = await chrome.tabs.get(task.tabId)
  return captureTasks.get(windowId) === task && tab.windowId === windowId && tab.active && tab.status === 'complete' && tab.url === task.url
}

async function captureViewport(windowId) {
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' })
  const response = await fetch(dataUrl)
  const bitmap = await createImageBitmap(await response.blob())
  const width = Math.min(SNAPSHOT_MAX_WIDTH, bitmap.width)
  const height = Math.round(bitmap.height * width / bitmap.width)
  const canvas = new OffscreenCanvas(width, height)
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(bitmap, 0, 0, width, height)
  bitmap.close()
  return canvas.convertToBlob(SNAPSHOT_ENCODING)
}

async function captureSnapshot(windowId, task, visitTime) {
  const previous = await getSnapshot(task.url)
  if (!await isCaptureTarget(windowId, task)) {
    return
  }
  // 后台网页可能比已保存的访问更早打开
  if (previous && previous.visitTime >= visitTime) {
    await chrome.storage.session.remove(pendingVisitKey(task.tabId))
    return
  }
  const image = await captureViewport(windowId)
  if (!await isCaptureTarget(windowId, task)) {
    return
  }

  // 等待补拍期间可能已删除历史记录
  const visits = await chrome.history.getVisits({ url: task.url })
  if (captureTasks.get(windowId) !== task) {
    return
  }
  if (visits.length) {
    await saveSnapshot(task.url, image, visitTime)
  }
  if (captureTasks.get(windowId) === task) {
    await chrome.storage.session.remove(pendingVisitKey(task.tabId))
  }
}
