/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '2.0.0-mx7ehs92';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-C52IdQhn.css","./assets/index-Dxczyr68.css","./assets/r-DOx1VDEp.css","./assets/invoice-page-BpufEXgx.css","./assets/boot-6tsdUXfa.css","./assets/account-DLONthci.js","./assets/i-DVlCy-_J.js","./assets/index-MrBrQoW4.js","./assets/client-B12tZFMh.js","./assets/receipt-BKsrMsiV.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-o1A28t8w.js","./assets/invoice-send-D5eM_zWc.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-DspPfNMC.js","./assets/boot-D1MVVh2l.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/ActivityLog-Fd0nJVM4.js","./assets/Expenses-CYXiJqlo.js","./assets/Reports-DR9c-Gq3.js","./assets/Settings-wq4iasE2.js","./assets/Staff-CWD-F-Ip.js","./assets/Attendance-BH7mInd6.js","./assets/PurchaseForm-CaP1qgKc.js","./assets/Products-DLuN81U-.js","./assets/scan-Cuuh69Fr.js","./assets/barcodegen-hdQkUWKA.js","./assets/Purchases-DH_0tZbd.js","./assets/Labels-BLiPGh2m.js","./assets/Notes-d3A2vHmP.js","./assets/Insights-uTO9Hxrk.js","./assets/staffInsights-vRW6iLwO.js","./assets/DayClose-rgQtkzJV.js","./assets/Vaults-CANM8tpB.js","./assets/Roster-BHoWg06S.js","./assets/Contacts-CBPKeP7K.js","./assets/Views-CZJIueTS.js","./assets/Repairs-BKmyzJSU.js","./assets/RepairSettings-DNGoo5wa.js","./assets/repairs-6ItpiFcT.js","./assets/Orders-g0VgRqOZ.js","./assets/Calendar-Bf_EOlj_.js","./assets/dataio-B-1mVTil.js","./assets/exporter-Byf-nDVQ.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-CWzOWsUM.js","./assets/core-RA_73t5P.js","./assets/excel-DeSv9Eto.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png"];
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
