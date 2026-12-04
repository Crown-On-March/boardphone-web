/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '2.1.2-mx8glcef';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-CoAcUR7B.css","./assets/index-BwTDXqU0.css","./assets/themes200-DSDm5AsK.css","./assets/r-DOx1VDEp.css","./assets/invoice-page-BpufEXgx.css","./assets/boot-6tsdUXfa.css","./assets/Login-CbD1dOHC.css","./assets/account-nzs8n28S.js","./assets/i-BghKAR3D.js","./assets/index-BNBeka3R.js","./assets/business-types-DcuC07wB.js","./assets/themes200-BJAXr4Mj.js","./assets/index-FE02xDAA.js","./assets/preload-helper-Dp1pzeXC.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-o1A28t8w.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-2ETQeUj4.js","./assets/boot-CY-u3-8L.js","./assets/Login-BfKeXgXd.js","./assets/Brand-DNS4YZYx.js","./assets/receipt-BRee6eLQ.js","./assets/invoice-send-D5eM_zWc.js","./assets/ActivityLog-aqtWJzyD.js","./assets/Expenses-B8icGrTN.js","./assets/Reports-B8NMsatQ.js","./assets/Settings-e83YDDdf.js","./assets/actbar-bmmm0CAY.js","./assets/Staff-BJa6ubsg.js","./assets/Attendance-C2IxgNyo.js","./assets/PurchaseForm-DScW270j.js","./assets/Products-DYMDdG9v.js","./assets/scan-Cuuh69Fr.js","./assets/barcodegen-hdQkUWKA.js","./assets/Purchases-BknJkUZe.js","./assets/Labels-DdD_dq9h.js","./assets/Notes-Cm4JN6Qx.js","./assets/Insights-B8hV27tJ.js","./assets/staffInsights-BNrKRUim.js","./assets/DayClose-D6pFCUfN.js","./assets/Vaults-BPF-SqdA.js","./assets/Roster-Dm5GhIvD.js","./assets/Contacts-BfXPcSfW.js","./assets/Views-Bn-NgTFS.js","./assets/Repairs-IUox2wWr.js","./assets/RepairSettings-Bn2SwZyZ.js","./assets/repairs-6ItpiFcT.js","./assets/Orders-DrvCqDWd.js","./assets/Calendar-BklJsi0t.js","./assets/PhoneScan-BvLciihj.js","./assets/dataio-B-qdyP19.js","./assets/exporter-CcoyoeEZ.js","./assets/client-yNuliyz7.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/ponyfill-BgO2iRT2.js","./assets/core-RA_73t5P.js","./assets/report-CWzOWsUM.js","./assets/excel-DeSv9Eto.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png"];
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
