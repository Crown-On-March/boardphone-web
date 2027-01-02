/* Crown On March POS service worker: caches the app shell only. Supabase traffic (/rest/, /auth/,
   /storage/, /functions/, realtime) and anything cross-origin is never cached or intercepted. */
const VERSION = '3.30.0-mye8nbwo';
const CACHE = 'bp-shell-' + VERSION;
const SHELL = ["./","./assets/account-EolWVMF_.css","./assets/c-Da8k1hTY.css","./assets/index-DxE_4O_9.css","./assets/v325-a11y-BkLDvvxL.css","./assets/r-CgjlPWEo.css","./assets/invoice-page-BbD391Wp.css","./assets/boot-CF1sqx-d.css","./assets/Login-flLHf87I.css","./assets/Expenses-BwEd1uPG.css","./assets/Settings-J9yMsj9C.css","./assets/RepairSettings-B4phBeyj.css","./assets/paydeliv-mBvl2EuW.css","./assets/Advisor-Cef2hRav.css","./assets/v317-steps-BVcAVsYr.css","./assets/v300-receiptdesign-GuKC8X_S.css","./assets/DayClose-5CUWbx6s.css","./assets/account-7gd_fPHk.js","./assets/c-C_L3Hssa.js","./assets/i-DkJNh04q.js","./assets/index-B5yxhXKp.js","./assets/tiers-C0FkpKhP.js","./assets/v325-a11y-a51Cuq8N.js","./assets/index-FE02xDAA.js","./assets/preload-helper-CTidjl2N.js","./assets/_commonjsHelpers-Cpj98o6Y.js","./assets/r-BTexxksw.js","./assets/sale-rules-CJbDYwug.js","./assets/brand-Cg6zBaEt.js","./assets/money-sign-C8R2_roT.js","./assets/modulepreload-polyfill-B5Qt9EMX.js","./assets/invoice-DKzbhdqM.js","./assets/boot-CW6T66aH.js","./assets/Login-CfvalpbN.js","./assets/Brand-Cy-p2X6i.js","./assets/shiftcal-289U6HtM.js","./assets/receipt-C_lf45QP.js","./assets/repairs-C6WvYzd0.js","./assets/invoice-send-DKwzzXpm.js","./assets/Expenses-B2ipt_nh.js","./assets/Reports-tUgD5vSP.js","./assets/Settings-DN-Ag23O.js","./assets/actbar-D8FHqYl6.js","./assets/PurchaseForm-BB_zG7ZN.js","./assets/Purchases-BJq6eKA9.js","./assets/Notes-BbL8vttw.js","./assets/Insights-LQ3NX2uo.js","./assets/Contacts-DFWZcdCN.js","./assets/GoogleSync-D18r8qhi.js","./assets/Repairs-uPsBUWPG.js","./assets/RepairSettings-CDHT5sp8.js","./assets/DrawerAlarm-TmD28TAS.js","./assets/PayQuestions-CivaGdmV.js","./assets/Orders-B0bCJwxc.js","./assets/Calendar-C1be5n_W.js","./assets/PhoneScan-CwXizU1_.js","./assets/Advisor-oSAJ2Nb9.js","./assets/PlatformHealth-Cq0D_2NF.js","./assets/index-DNRf-bvf.js","./assets/client-config-DG3y5wNH.js","./assets/core-DDqhrfTa.js","./assets/popup-D5TmLjN-.js","./assets/client-yNuliyz7.js","./assets/ReportExport-57jvZdT8.js","./assets/dataio-BpEymm-h.js","./assets/reportExport-BmzIyZrx.js","./assets/v317-steps-DhVYmwM7.js","./assets/repair-label-BSXRB43-.js","./assets/DayClose-DQBJsd_M.js","./assets/roll-Dz6QgufP.js","./assets/LabelDesigner-CzzYaNgt.js","./assets/ReceiptDesigner-BF9B5qC4.js","./assets/SalePrints-D1nE8kGV.js","./assets/PrintDesigner-D_B6e0qT.js","./assets/SimpleHome-D7kBrDle.js","./assets/SimpleMe-BRgVPBFO.js","./assets/ManagerShop-C1SxhEFZ.js","./assets/ponyfill-BgO2iRT2.js","./assets/report-CQypGkNo.js","./assets/roster-CJwXLLjl.js","./assets/aisle-hanger-A5-2sided-1-e5hUE4GS.js","./assets/sale-poster-percent-A3-1-CaNl4Tvb.js","./assets/sale-poster-percent-A4-1-C-cfgZMI.js","./assets/sale-poster-price-A4-1-oxrWW6D4.js","./assets/sale-tag-2sided-print-bleed3mm-1-Crf5eKUr.js","./assets/sale-tag-2sided-print-bleed3mm-2-DX_d3akG.js","./assets/shelf-strips-4-per-A4-1-ISXMjwMX.js","./icon-color.png","./icon-reverse.png","./riyal.png","./logo-full.png","./manifest.webmanifest","./fonts/Almarai-300.woff2","./fonts/Almarai-400.woff2","./fonts/Almarai-700.woff2","./fonts/Almarai-800.woff2","./icons/icon-192.png","./icons/icon-512.png","./icons/favicon-64.png","./icons/apple-touch-icon.png","./sounds/chime.mp3","./sounds/bells.mp3","./sounds/coins.mp3","./sounds/pop.mp3","./sounds/oud.mp3","./sounds/overdue.mp3"];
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
