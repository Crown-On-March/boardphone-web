/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '3.25.0-myan3j2r';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-DpUdf2JF.css","./assets/c-C7EHYFyE.css","./assets/index-DxE_4O_9.css","./assets/v324-paybtns-7QmWF0vJ.css","./assets/r-CgjlPWEo.css","./assets/invoice-page-BbD391Wp.css","./assets/boot-Cl9iwQTe.css","./assets/Login-Dp7LLPsi.css","./assets/Settings-B3GKxuFh.css","./assets/RepairSettings-B4phBeyj.css","./assets/Advisor-B4tOQjmt.css","./assets/v317-steps-Bwt2jHX9.css","./assets/v300-receiptdesign-DL9fBBWc.css","./assets/DayClose-5CUWbx6s.css","./assets/account-CoWXsf4Y.js","./assets/c-TSxU5blJ.js","./assets/i-SK1BTyR1.js","./assets/index-BR1Qb-b-.js","./assets/tiers-C0FkpKhP.js","./assets/v324-paybtns-lnom8Cpw.js","./assets/index-FE02xDAA.js","./assets/preload-helper-CTidjl2N.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-Cor7JnGs.js","./assets/sale-rules-mc8TEpyH.js","./assets/brand-Cg6zBaEt.js","./assets/money-sign-C8R2_roT.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-CWTEGam_.js","./assets/boot-DS0wBNM7.js","./assets/Login-COYuYcel.js","./assets/Brand-Cy-p2X6i.js","./assets/shiftcal-289U6HtM.js","./assets/receipt-C9Mv7Mc4.js","./assets/repairs-CPtpPvri.js","./assets/invoice-send-CMdIfaxJ.js","./assets/Expenses-BDYc9sfL.js","./assets/Reports-DISsF2y7.js","./assets/Settings-MSx1V5_I.js","./assets/actbar-D8FHqYl6.js","./assets/PurchaseForm-D5UmB6Xf.js","./assets/Purchases-BPwWGPw7.js","./assets/Notes-DIqzjbnZ.js","./assets/Insights-ByJpw9wS.js","./assets/Contacts-C2nCi-1l.js","./assets/GoogleSync-BsamuL7r.js","./assets/Repairs-BRGD1VZz.js","./assets/RepairSettings-Dn46lRQt.js","./assets/DrawerAlarm-jtR7l8G1.js","./assets/Orders-Wvxdako7.js","./assets/Calendar-B5uRpaWI.js","./assets/PhoneScan-Be5vYARD.js","./assets/Advisor-DJyOF3CR.js","./assets/PlatformHealth-IsVp7-0G.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-DDqhrfTa.js","./assets/popup-CuYTspFl.js","./assets/client-yNuliyz7.js","./assets/ReportExport-Dg8mBzOn.js","./assets/dataio-S4x1OAQ2.js","./assets/reportExport-e8ZvacYv.js","./assets/v317-steps-CbtfgIdL.js","./assets/repair-label-ahura1TZ.js","./assets/DayClose-C8JEuqjt.js","./assets/roll-Dz6QgufP.js","./assets/LabelDesigner-CI1OGqDm.js","./assets/ReceiptDesigner-C6Bpgzc5.js","./assets/SalePrints-lWmo3iYo.js","./assets/PrintDesigner-CaMlJRHz.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-BNYeqMzJ.js","./assets/roster-CJwXLLjl.js","./assets/aisle-hanger-A5-2sided-1-e5hUE4GS.js","./assets/sale-poster-percent-A3-1-CaNl4Tvb.js","./assets/sale-poster-percent-A4-1-C-cfgZMI.js","./assets/sale-poster-price-A4-1-oxrWW6D4.js","./assets/sale-tag-2sided-print-bleed3mm-1-Crf5eKUr.js","./assets/sale-tag-2sided-print-bleed3mm-2-DX_d3akG.js","./assets/shelf-strips-4-per-A4-1-ISXMjwMX.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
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
