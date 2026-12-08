/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '2.6.2-mxe0zrjg';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-Bj0HFk9G.css","./assets/v251-paydevices-DgHAig2w.css","./assets/r-DOx1VDEp.css","./assets/invoice-page-Sr9SKH6Q.css","./assets/boot-BEBBE6Py.css","./assets/Login-CJ_VbMqO.css","./assets/Products-BxnlMTVc.css","./assets/v300-receiptdesign-DN_Tc99c.css","./assets/account-CXjZrERY.js","./assets/i-X9oT8Xke.js","./assets/index-B46Ajkpb.js","./assets/business-types-DcuC07wB.js","./assets/v251-paydevices-CNTg-ImQ.js","./assets/index-FE02xDAA.js","./assets/preload-helper-Dp1pzeXC.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-uHc_c-DD.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-CuZMryYa.js","./assets/boot-ZymcMAFV.js","./assets/Login-CZlMwz9N.js","./assets/Brand-CpoL5nfA.js","./assets/receipt-qOlDCC6s.js","./assets/repairs-BSIf3K35.js","./assets/invoice-send-Dug1Pam8.js","./assets/brand-B-S87x3C.js","./assets/ActivityLog-DA3OkX0y.js","./assets/Expenses-CwK0qNfr.js","./assets/Reports-DTxcfDxT.js","./assets/Settings-CjKbx5QP.js","./assets/actbar-bmmm0CAY.js","./assets/Staff-DlOkaw_Y.js","./assets/Attendance-DjoX0aYD.js","./assets/PurchaseForm-bqfgkdcd.js","./assets/Products-D-nQTdh5.js","./assets/Purchases-U9HG8PgL.js","./assets/Notes-Bm2mTdI7.js","./assets/Insights-rM5LFcTE.js","./assets/staffInsights-BYNFko_d.js","./assets/Roster-BU6_4FVr.js","./assets/Contacts-7rDKoh0D.js","./assets/ContactCard-BjS3NxKw.js","./assets/Views-BICGoePI.js","./assets/Repairs-B3P1g5Gk.js","./assets/RepairSettings-DyJzbJkw.js","./assets/Labels-DPiRVE3A.js","./assets/Orders-DYVZDs85.js","./assets/Calendar-DSs7sMJz.js","./assets/PhoneScan-BPNXUfa2.js","./assets/Advisor-BEweY7sG.js","./assets/LabelDesigner-FFwE_329.js","./assets/labelPrint-BzQ6bme1.js","./assets/ReceiptDesigner-Dj-A2Kam.js","./assets/DayClose-D-bxKUVP.js","./assets/roll-Dz6QgufP.js","./assets/repair-label-Q2Uo0HHl.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-Cg5eJ9Jy.js","./assets/client-yNuliyz7.js","./assets/exporter-DZTSdOnj.js","./assets/dataio-CTt0KPWk.js","./assets/insights-BAOtWVX0.js","./assets/advisorRun-D2hPiOw5.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-B-mbCYes.js","./assets/excel-QBlbaBBS.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
const NEVER = /\/(rest|auth|storage|functions|realtime)\/v\d/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

// A new build takes over at once (skipWaiting + claim), but a tab opened on the previous build keeps
// running its old index-*.js, which lazily loads that build's receipt/Excel chunks; those files are gone
// from the server after a deploy. So the previous build's cache is kept (lookups search every cache)
// and only older ones are deleted. A tab that is two deploys old gets the APP_UPDATED message.
const KEPT = 'bp-shell-kept';
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const meta = await caches.open(KEPT);
    const prev = await meta.match('./__current').then((r) => (r ? r.text() : null));
    const keep = new Set([CACHE, KEPT]);
    if (prev && prev !== CACHE) keep.add(prev);
    await Promise.all((await caches.keys()).filter((k) => k.startsWith('bp-shell-') && !keep.has(k)).map((k) => caches.delete(k)));
    await meta.put('./__current', new Response(CACHE));
    await self.clients.claim();
  })());
});

// this build's cache first, then the kept previous build (its lazy chunks)
const lookup = (req) => caches.open(CACHE).then((c) => c.match(req, { ignoreSearch: true }))
  .then((hit) => hit || caches.match(req, { ignoreSearch: true }));

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || NEVER.test(url.pathname)) return; // network only, untouched
  if (req.mode === 'navigate') {
    // network first so a new version shows up; cached shell when offline
    e.respondWith(fetch(req).then((res) => {
      const copy = res.clone();
      if (res.ok) caches.open(CACHE).then((c) => c.put('./', copy));
      return res;
    }).catch(() => lookup('./').then((r) => r || lookup(req))));
    return;
  }
  // 1.9.4: files outside the shell (scanner wasm, Excel chunk, A4 fonts) are fetched once and kept in this build's cache
  e.respondWith(lookup(req).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok && res.type === 'basic' && /\/(assets|fonts)\//.test(url.pathname)) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
    return res;
  })));
});

// 2.4 phone notifications (Web Push from the Edge Function notify-push): show it, and open the app on the screen it
// is about when tapped (an open tab is focused and told where to go; else a new one opens at that screen).
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: e.data ? e.data.text() : '' }; }
  const title = d.title || 'Crown On March POS';
  e.waitUntil(self.registration.showNotification(title, {
    body: d.body || '', tag: d.tag || undefined, renotify: !!d.tag, icon: './icons/icon-192.png', badge: './icons/favicon-64.png',
    lang: d.lang || 'ar', dir: d.lang === 'en' ? 'ltr' : 'rtl', data: { go: d.go || null },
  }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const go = (e.notification.data && e.notification.data.go) || null;
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const tab = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (tab) { await tab.focus(); tab.postMessage({ type: 'bp-notify-open', go }); return; }
    const hash = go && go.page ? `#${go.page}` : '';
    await self.clients.openWindow(`./${hash}`);
  })());
});
