// Big Order 管理系統:網頁推播的 service worker
// 只負責「收到推播 → 跳通知」和「點通知 → 打開系統(管理員到寄信助手、AC 到訂單明細)」;不做離線快取,網頁更新照常即時生效

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', function (event) {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch (e) {
    data = { body: event.data ? event.data.text() : '' };
  }
  event.waitUntil(self.registration.showNotification(data.title || 'Big Order 管理系統', {
    body: data.body || '',
    icon: 'icons/icon-192.png',
    badge: 'icons/icon-192.png',
    data: { url: data.url || 'ACReport.html#mail' },
    lang: 'zh-TW'
  }));
});

// ===== 背景自動重新登記推播(2026-12-18)=====
// 瀏覽器自己換了推播網址(舊的過期、失效)時,用網頁開通知時存在 IndexedDB 的裝置金鑰,把伺服器上的登記搬到新網址。
// 觸發時機:pushsubscriptionchange(Safari、Firefox;Chrome 只在重新允許通知時)、
// periodicsync「push-check」(Chrome 加入桌面後,大約每 12 小時一次)。使用者按過「關閉通知」就沒有金鑰,什麼都不做
function readPushRecord() {
  return new Promise(function (resolve) {
    try {
      const open = indexedDB.open('bigorder-push', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('kv'); };
      open.onerror = function () { resolve(null); };
      open.onsuccess = function () {
        const db = open.result;
        try {
          const req = db.transaction('kv', 'readonly').objectStore('kv').get('push');
          req.onsuccess = function () { db.close(); resolve(req.result || null); };
          req.onerror = function () { db.close(); resolve(null); };
        } catch (e) { db.close(); resolve(null); }
      };
    } catch (e) { resolve(null); }
  });
}

function b64urlBytes(s) {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function renewCall(rec, sub) {
  return fetch(rec.api, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'pushRenew', token: rec.token, subscription: sub.toJSON() })
  }).then(function (r) { return r.json(); });
}

// 只送到我們自己的後端(Supabase);金鑰、網址格式不對就不送
function okRecord(rec) {
  return !!(rec && typeof rec.token === 'string' && rec.token.length >= 40 &&
    typeof rec.api === 'string' && /^https:\/\/[a-z0-9]+\.supabase\.co\/functions\/v1\/api$/.test(rec.api));
}

function renewPush(newSub, oldSub) {
  return readPushRecord().then(function (rec) {
    if (!okRecord(rec)) return null;
    return self.registration.pushManager.permissionState({ userVisibleOnly: true }).then(function (perm) {
      if (perm !== 'granted') return null;
      const key = (oldSub && oldSub.options && oldSub.options.applicationServerKey) ||
        (rec.publicKey ? b64urlBytes(rec.publicKey) : null);
      const fresh = function () {
        if (!key) return Promise.resolve(null);
        return self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      };
      const current = newSub ? Promise.resolve(newSub)
        : self.registration.pushManager.getSubscription().then(function (s) { return s || fresh(); });
      return current.then(function (sub) {
        if (!sub) return null;
        return renewCall(rec, sub).then(function (res) {
          // 伺服器說這個網址就是失效的那個:退掉、換一組新的再登記一次
          if (res && res.success && res.result === 'dead') {
            return sub.unsubscribe().then(fresh).then(function (s2) { return s2 ? renewCall(rec, s2) : null; });
          }
          return res;
        });
      });
    });
  }).catch(function () { return null; });
}

self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(renewPush(event.newSubscription || null, event.oldSubscription || null));
});

self.addEventListener('periodicsync', function (event) {
  if (event.tag === 'push-check') event.waitUntil(renewPush(null, null));
});

// 只開自己網站的頁面(推播內容是我們伺服器加密送來的,這裡再擋一次以防萬一)
function safeUrl(u) {
  try {
    const url = new URL(u, self.registration.scope);
    return url.origin === self.location.origin ? url.href : new URL('ACReport.html#mail', self.registration.scope).href;
  } catch (e) {
    return new URL('ACReport.html#mail', self.registration.scope).href;
  }
}

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const target = safeUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
    // 已經開著系統的話,切過去並請它打開寄信助手(管理員)/ 重新讀訂單明細(AC);不另開一個、不重新載入
    for (const c of list) {
      // 管理員的「預覽 RC/AC」分頁不算(那是別人的畫面)
      if (c.url.indexOf('ACReport.html') !== -1 && c.url.indexOf('preview=') === -1 && 'focus' in c) {
        c.postMessage({ type: target.indexOf('#mail') !== -1 ? 'openMail' : 'openOrders' });
        return c.focus().catch(function () { return null; });
      }
    }
    return self.clients.openWindow(target);
  }));
});
