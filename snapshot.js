export const MAX_SNAPSHOTS = 600
export const snapshotChanges = new BroadcastChannel('snapshotChanges')
let databasePromise

function openSnapshotDatabase() {
  if (!databasePromise) {
    databasePromise = new Promise(function (resolve, reject) {
      const request = indexedDB.open('historySnapshots', 1)
      request.onupgradeneeded = function () {
        const store = request.result.createObjectStore('snapshots', { keyPath: 'url' })
        store.createIndex('captureTime', 'captureTime')
      }
      request.onsuccess = function () {
        resolve(request.result)
      }
      request.onerror = function () {
        databasePromise = undefined
        reject(request.error)
      }
    })
  }
  return databasePromise
}

// 按 Blob 的字节数统计图片占用，无需解码图片
export async function getSnapshotSummary() {
  const database = await openSnapshotDatabase()
  return new Promise(function (resolve, reject) {
    const request = database.transaction('snapshots').objectStore('snapshots').getAll()
    request.onsuccess = function () {
      const urls = new Set()
      let totalBytes = 0
      for (const snapshot of request.result) {
        urls.add(snapshot.url)
        totalBytes += snapshot.image.size
      }
      resolve({ urls, totalBytes })
    }
    request.onerror = function () {
      reject(request.error)
    }
  })
}

export async function getSnapshot(url) {
  const database = await openSnapshotDatabase()
  return new Promise(function (resolve, reject) {
    const request = database.transaction('snapshots').objectStore('snapshots').get(url)
    request.onsuccess = function () {
      resolve(request.result)
    }
    request.onerror = function () {
      reject(request.error)
    }
  })
}

async function updateSnapshots(update) {
  const database = await openSnapshotDatabase()
  return new Promise(function (resolve, reject) {
    const transaction = database.transaction('snapshots', 'readwrite')
    transaction.oncomplete = function () {
      snapshotChanges.postMessage(null)
      resolve()
    }
    transaction.onabort = function () {
      reject(transaction.error)
    }
    update(transaction.objectStore('snapshots'))
  })
}

// 在写入事务中复核访问顺序，避免多个窗口并发截图时旧访问覆盖新访问
export function saveSnapshot(url, image, visitTime) {
  return updateSnapshots(function (store) {
    const current = store.get(url)
    current.onsuccess = function () {
      if (current.result && current.result.visitTime >= visitTime) {
        return
      }
      store.put({ url, image, visitTime, captureTime: Date.now() })
      if (!current.result) {
        trimSnapshots(store)
      }
    }
  })
}

function trimSnapshots(store) {
  const count = store.count()
  count.onsuccess = function () {
    if (count.result > MAX_SNAPSHOTS) {
      const oldest = store.index('captureTime').openKeyCursor()
      oldest.onsuccess = function () {
        store.delete(oldest.result.primaryKey)
      }
    }
  }
}

export function removeSnapshots({ allHistory, urls }) {
  return updateSnapshots(function (store) {
    if (allHistory) {
      store.clear()
    } else {
      for (const url of urls) {
        store.delete(url)
      }
    }
  })
}
