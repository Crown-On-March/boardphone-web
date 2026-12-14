/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '3.7.0-mxmlcnqr';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-B_nCEHxx.css","./assets/v340-printdesign-ClbGjKZ-.css","./assets/r-CgjlPWEo.css","./assets/invoice-page-C8CvnCps.css","./assets/boot-Bs1FsdqT.css","./assets/Login-BD4SNkoX.css","./assets/Settings-CiDMjByg.css","./assets/RepairSettings-B4phBeyj.css","./assets/Advisor-B133icvb.css","./assets/v300-receiptdesign-BShwEd8f.css","./assets/account-CxbkhFe4.js","./assets/i-Bnj66k1F.js","./assets/index-CkmPro6a.js","./assets/tiers-mcVdc6XL.js","./assets/v340-printdesign-DmRolamt.js","./assets/index-FE02xDAA.js","./assets/preload-helper-Dp1pzeXC.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-DcbQjK4Y.js","./assets/barcode-9poui9tb.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-DOIpughd.js","./assets/boot-DGXWecFO.js","./assets/Login-Dx49Th4f.js","./assets/Brand-CZRZ63hk.js","./assets/receipt-BVgpmKb2.js","./assets/repairs-BxOxTNkv.js","./assets/invoice-send-CYUfp_Ff.js","./assets/brand-Cq0AY8WG.js","./assets/Expenses-CPX2odhh.js","./assets/Reports-C8fhd9JL.js","./assets/Settings-Oh7Olaiu.js","./assets/actbar-D8FHqYl6.js","./assets/PurchaseForm-DXC1baCV.js","./assets/Purchases-BgVz4Th8.js","./assets/Notes-WSlPF74y.js","./assets/Insights-CHCXvzYl.js","./assets/Staff-8BJ5AHsf.js","./assets/Attendance-CYSU58E0.js","./assets/Contacts-CCe3pu5b.js","./assets/ContactCard-dORweStP.js","./assets/Repairs-DJEM-tBE.js","./assets/RepairSettings-UJo0yhv3.js","./assets/Orders-Bs8Fa1Mj.js","./assets/Calendar-C5yqL8wI.js","./assets/PhoneScan-C6uonv8O.js","./assets/Advisor-CpCqy-Tx.js","./assets/PrintDesigner-CGAFuJnL.js","./assets/LabelDesigner-DlXgnuLp.js","./assets/ReceiptDesigner-3L_6_iSS.js","./assets/repair-label-eLSxGFEe.js","./assets/SalePrints-BRvyxu4Y.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-BTXDJ7i6.js","./assets/client-yNuliyz7.js","./assets/staffInsights-54DjO6k1.js","./assets/dataio-DFYMprHF.js","./assets/advisorRun-C4ME9s_Z.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-aMkzrYOy.js","./assets/roster-B-fsSls8.js","./assets/aisle-hanger-A5-2sided-1-e5hUE4GS.js","./assets/sale-poster-percent-A3-1-CaNl4Tvb.js","./assets/sale-poster-percent-A4-1-C-cfgZMI.js","./assets/sale-poster-price-A4-1-oxrWW6D4.js","./assets/sale-tag-2sided-print-bleed3mm-1-Crf5eKUr.js","./assets/sale-tag-2sided-print-bleed3mm-2-DX_d3akG.js","./assets/shelf-strips-4-per-A4-1-ISXMjwMX.js","./assets/excel-Dt2fBU-c.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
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
