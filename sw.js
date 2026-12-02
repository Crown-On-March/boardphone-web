/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '2.0.0-mx5vct2a';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/index-BM-lLSsm.css","./assets/r-DOx1VDEp.css","./assets/invoice-page-BpufEXgx.css","./assets/boot-6tsdUXfa.css","./assets/i-DtxkJ4vs.js","./assets/index-PDo9Dz0L.js","./assets/receipt-DtKHgWjE.js","./assets/r-SV1qOVm_.js","./assets/invoice-send-CCf8tnNk.js","./assets/invoice-BK9zU5zr.js","./assets/boot-DW-VZdsQ.js","./assets/client-config-DLNWM5Yv.js","./assets/ActivityLog-Dg_6CdZx.js","./assets/Expenses-CvezC0g6.js","./assets/Reports-BSHQXUZE.js","./assets/Settings-Bedq3Dn2.js","./assets/Staff-CP-5CqEC.js","./assets/Attendance-DjpG-WDA.js","./assets/PurchaseForm-D8J6XsHG.js","./assets/Products-D7-X72jF.js","./assets/scan-Cuuh69Fr.js","./assets/barcodegen-hdQkUWKA.js","./assets/Purchases-A_P4cuJ4.js","./assets/Labels-nhNPoBQe.js","./assets/Notes-2SCDDm4_.js","./assets/Insights-ghdA8oug.js","./assets/staffInsights-Bo8P69cZ.js","./assets/DayClose-BPj2JYEM.js","./assets/Vaults-DE4s2CnL.js","./assets/Roster-BF93ugyi.js","./assets/Contacts-DnylAkiR.js","./assets/Views-BrmhMhLE.js","./assets/Repairs-JsZEbv9S.js","./assets/RepairSettings-HcQV0JjK.js","./assets/repairs-D5l4sFsA.js","./assets/Orders-DX_mpEbZ.js","./assets/Calendar-D5-I3kOr.js","./assets/dataio-DI6VvA6s.js","./assets/exporter-3T1iMwY6.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-CWzOWsUM.js","./assets/core-RA_73t5P.js","./assets/excel-DeSv9Eto.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png"];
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
