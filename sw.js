/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '2.3.1-mxaxyf06';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-BblS7Uig.css","./assets/index-GR0mEilj.css","./assets/themes200-DSDm5AsK.css","./assets/r-DOx1VDEp.css","./assets/invoice-page-BpufEXgx.css","./assets/boot-6tsdUXfa.css","./assets/Login-BqtDNayj.css","./assets/Products-DEPB4opu.css","./assets/account-CnAXS9wL.js","./assets/i-CIgIRTbY.js","./assets/index-Cz_wgKq9.js","./assets/business-types-DcuC07wB.js","./assets/themes200-B4nUeE-R.js","./assets/index-FE02xDAA.js","./assets/preload-helper-Dp1pzeXC.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-Csp0nQNc.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-CiW7ACXI.js","./assets/boot-DAQ4EQy_.js","./assets/Login-BnrabM4p.js","./assets/Brand-DEOI7fHm.js","./assets/receipt-CEGw1X8r.js","./assets/brand-B-S87x3C.js","./assets/repairs-BCf9Vwqn.js","./assets/invoice-send-DgTFhAhu.js","./assets/ActivityLog-CyTz51XO.js","./assets/Expenses-D5C7UA6d.js","./assets/Reports-C_QbCT-u.js","./assets/Settings-BP96XheS.js","./assets/actbar-bmmm0CAY.js","./assets/Staff-BfGeshBL.js","./assets/Attendance-DHPCX12v.js","./assets/PurchaseForm-Dh68ltfr.js","./assets/Products-dmE9ltBI.js","./assets/Purchases-CY-Ak81C.js","./assets/Labels-C10gOtcz.js","./assets/Notes-BXUs8KZL.js","./assets/Insights-ChUDf1UD.js","./assets/staffInsights-DQJo8b7X.js","./assets/DayClose-DNoIG6Zw.js","./assets/Vaults-g00eVfJ-.js","./assets/Roster-Cq9JgGLe.js","./assets/Contacts-9JkVSTqP.js","./assets/ContactCard-CHE1jCja.js","./assets/Views-8rwThGFq.js","./assets/Repairs-tg7mkHBE.js","./assets/RepairSettings-D6eHSj_H.js","./assets/Orders-DEyaEpVI.js","./assets/Calendar-rS8MrH2W.js","./assets/PhoneScan-C49lDs4-.js","./assets/Advisor-BcunkEhB.js","./assets/LabelDesigner-BXNc9UaC.js","./assets/repair-label-DKNLvY_n.js","./assets/labelPrint-D7GCYgSa.js","./assets/dataio-By3mfNao.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-COMsXYDg.js","./assets/client-yNuliyz7.js","./assets/exporter-WcOL8rQM.js","./assets/insights-BAOtWVX0.js","./assets/advisorRun-BrpD_XOp.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-BaBP3xBZ.js","./assets/excel-QBlbaBBS.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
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
