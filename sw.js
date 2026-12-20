/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '3.16.3-mxv3zmnv';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-DpUdf2JF.css","./assets/index-DxE_4O_9.css","./assets/v340-printdesign-DZ-wC_9H.css","./assets/r-CgjlPWEo.css","./assets/invoice-page-BbD391Wp.css","./assets/boot-Cl9iwQTe.css","./assets/Login-4PxCwqoG.css","./assets/Settings-B3GKxuFh.css","./assets/Advisor-B4tOQjmt.css","./assets/account-DxuoocM7.js","./assets/i-Rsb-VjhL.js","./assets/index-CHHeLncf.js","./assets/tiers-mcVdc6XL.js","./assets/v340-printdesign-DuAZF4wm.js","./assets/index-FE02xDAA.js","./assets/preload-helper-CTidjl2N.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-B8m0tawp.js","./assets/barcode-9poui9tb.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-NNiUnXlh.js","./assets/boot-Ct7vzWJu.js","./assets/Login-B38fhfyO.js","./assets/Brand-DiO17lay.js","./assets/receipt-B9w2MQYs.js","./assets/repairs-CQDbdZJE.js","./assets/invoice-send-BG5WsGbt.js","./assets/brand-Cq0AY8WG.js","./assets/Expenses-DFvgFsHr.js","./assets/Reports-C1MiZ23m.js","./assets/Settings-TE2imydc.js","./assets/actbar-D8FHqYl6.js","./assets/PurchaseForm-CP0_WRaT.js","./assets/Purchases-YcmrR_T-.js","./assets/Notes-o3875Nri.js","./assets/Insights-BFDJhoCY.js","./assets/Staff-Bwavng0y.js","./assets/Attendance-QMKqJngo.js","./assets/NoteEditor-D8QXtcpA.js","./assets/ScanInvoice-DUU3Tx83.js","./assets/Contacts-D9DXksox.js","./assets/ContactCard-DlMTdK2U.js","./assets/Orders-NXgwSNwL.js","./assets/Calendar-D1WvKGix.js","./assets/PhoneScan-BYDBk7xI.js","./assets/Advisor-v18d8ODz.js","./assets/PrintDesigner-CWYgxB9N.js","./assets/LabelDesigner-DOKIO9vM.js","./assets/ReceiptDesigner-B5SuoFcJ.js","./assets/DayClose-Bvfg-xWj.js","./assets/ReportExport-sFKG9oGp.js","./assets/SalePrints-DKSQDeA9.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-znyf_NkR.js","./assets/client-yNuliyz7.js","./assets/dataio-BzQR1N1P.js","./assets/reportExport-BuNhx1FF.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-BVaLkFN2.js","./assets/roster-BUMYpyuY.js","./assets/aisle-hanger-A5-2sided-1-e5hUE4GS.js","./assets/sale-poster-percent-A3-1-CaNl4Tvb.js","./assets/sale-poster-percent-A4-1-C-cfgZMI.js","./assets/sale-poster-price-A4-1-oxrWW6D4.js","./assets/sale-tag-2sided-print-bleed3mm-1-Crf5eKUr.js","./assets/sale-tag-2sided-print-bleed3mm-2-DX_d3akG.js","./assets/shelf-strips-4-per-A4-1-ISXMjwMX.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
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
