import{b as T}from"./barcode-9poui9tb.js";import{r as x,a6 as z,h as j,G as R,M as G}from"./repairs-CyJI3oQ2.js";import{cg as B,hh as I,ht as P,hu as Z,hm as J,gN as K,s as Q,w as y,S as D}from"./invoice-send-DMTtjXAo.js";import{d as O,a as C,c as E,e as H}from"./receipt-CCEa3qtG.js";const a=e=>String(e??"").replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t]),_=e=>(Math.round(Number(e)||0)/100).toFixed(2).replace(/\.00$/,""),U=e=>{const t=String(e||"").match(/^(\d{4})-(\d{2})-(\d{2})/);return t?`${t[3]}/${t[2]}`:""},V=e=>String(e||"").replace(" ","T").slice(11,16),W=e=>{const t=String(e||"").replace(/\D/g,"");return t.length>=4?`•••• ${t.slice(-4)}`:""},S=e=>{const t=Q(e||{});return t&&typeof t.labels=="object"&&t.labels&&!Array.isArray(t.labels)?t.labels:{}};function N(e={}){const t=S(e),i=B(t.paper);if(i.all)return i;const d=x(e.repair_settings).label,r=z[d.size]||z["38x25"];return B({...i,size:"custom",w:d.size==="custom"?d.w:r.w,h:d.size==="custom"?d.h:r.h})}function ie(e){if(e&&(e.repair_settings!==void 0||e.sales_rules!==void 0)){const d=N(e);return{w:d.w,h:d.h}}const t=x(e).label,i=z[t.size]||z["38x25"];return t.size==="custom"?{w:t.w,h:t.h}:{w:i.w,h:i.h}}const L=(e,t)=>`${e?`@font-face{font-family:Almarai;font-weight:400;src:url(${e})}`:""}${t?`@font-face{font-family:Almarai;font-weight:700 800;src:url(${t})}`:""}`,X=(e,t,i,d="")=>{const r=(t==="qr"||t==="both")&&i?`<div class="qr">${i(e)}</div>`:"",n=t!=="qr"||!i?`<div class="bars">${T(e,"code128")}</div>`:"";return`<div class="code ${d}">${n}${r}</div>`};function Y(e,t={},{qrSvg:i}={}){const d=x(t.repair_settings),r=d.label,n=r.show,p=N(t),b=t.shop_name_ar||t.shop_name_en||"",c=e.received_at||e.created_at||"",f=[n.name&&e.customer_name,n.phone?e.customer_phone:n.phone4?W(e.customer_phone):""].filter(Boolean),h=[n.device&&e.device,n.issue&&e.issue].filter(Boolean),$=[n.tech&&e.tech_name,n.passcode&&e.passcode?`🔑 ${e.passcode}`:""].filter(Boolean),s={};if(n.shop&&b&&(s.shop={html:a(b),text:b}),n.date&&c){const o=U(c)+(p.h>=40?" "+V(c):"");s.date={html:a(o),text:o,ltr:!0}}d.deposit.show.label&&j(e)>0&&(s.dep={html:'<span class="dep">عربون ✓</span>',text:"عربون ✓ "}),f.length&&(s.who={html:f.map((o,u)=>u?`<bdi class="ltr">${a(o)}</bdi>`:a(o)).join(" · "),text:f.join(" · ")}),h.length&&(s.dev={html:h.map(a).join(" · "),text:h.join(" · ")}),$.length&&(s.extra={html:$.map(a).join(" · "),text:$.join(" · ")});const m=String(e.label||"");if(m){const o=(r.code==="qr"||r.code==="both")&&i?`<div class="qr">${i(m)}</div>`:"",u=r.code!=="qr"||!i?`<div class="bars">${T(m,"code128",{quiet:0})}</div>`:"";s.barcode={kind:"code",html:u+o},s.no={html:a(m),text:m,ltr:!0}}return s}function ee(e,t,i){var p;const d=I(t),r=Object.fromEntries(Object.keys(i).map(b=>[b,!0])),n=P("repair",r,d,{code:x(e.repair_settings).label.code});return Z((p=S(e).layouts)==null?void 0:p.repair,n,d,r)}function ne(e,t={},{qrSvg:i,font400:d,font800:r,copies:n,preview:p}={}){const b=x(t.repair_settings).label,c=S(t),f=N(t),h=p?{...f,rotate:0}:f,$=Y(e,t,{qrSvg:i}),s=J(h,ee(t,h,$),$),m=Math.max(1,Math.min(5,Number(n??b.copies)||1)),o=u=>Number.isFinite(Number(c[u]))?Math.min(10,Math.max(-10,Number(c[u]))):0;return K(h,Array(m).fill(s),{dx:p?0:o("dx"),dy:p?0:o("dy"),font400:d,font800:r,title:e.label,preview:p})}function de(e,t={},{qrSvg:i,font400:d,font800:r,riyal:n="ر.س",width:p=58,design:b}={}){const c=x(t.repair_settings),f=O(b||C(t),"repair"),h=t.shop_name_ar||t.shop_name_en||"",$=String(c.terms||"").replace(/\{warranty_days\}/g,String(c.warranty_days)).split(`
`).map(g=>g.trim()).filter(Boolean),s=(g,M,F,q="")=>M?`<div class="kv"${q?` data-k="${q}"`:""}><span>${a(g)}</span><b${F?' class="ltr"':""}>${M}</b></div>`:"",m=c.deposit,o=m.show.slip?j(e):0,u=R(e).filter(g=>Number(g.dep)>0),l=u[u.length-1],v=[...new Set(u.map(g=>G[g.method]||g.method))].join(" + "),k=Number(e.estimate)||0,w=o>0?`<div class="dep">${s("العربون المدفوع",y(_(o),n),!0)}${s("طريقة الدفع",a(`${v}${l&&l.at?` · ${String(l.at).replace("T"," ").slice(5,16)}`:""}`))}${k>o?s("المتبقي التقريبي",y(_(k-o),n),!0):""}</div>`:"",A=o>0&&m.terms?`العربون يُخصم من الفاتورة عند الاستلام${m.cancel==="fee"||m.cancel==="ask"?`، وعند إلغاء الطلب يُرد بعد خصم رسوم الفحص ${m.fee} ريال`:""}.`:"";return`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${a(e.label)}</title><style>
@page{margin:3mm 0}
${L(d,r)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Almarai,Tahoma,Arial,sans-serif;color:#000;width:${p<=58?48:72}mm;font-size:3.1mm;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.ltr{direction:ltr;unicode-bidi:isolate}
h1{font-size:4.2mm;text-align:center}.sub{text-align:center;font-size:3mm;margin-bottom:2mm}
.code{display:flex;justify-content:center;gap:2mm;align-items:center}.bars{width:88%;height:13mm}.bars svg{width:100%;height:100%;display:block}
.qr{width:20mm;height:20mm}.qr svg{width:100%;height:100%}
.no{font-family:Arial,sans-serif;font-weight:800;text-align:center;font-size:5mm;letter-spacing:.4mm;direction:ltr;margin:1mm 0 2mm}
.kv{display:flex;justify-content:space-between;gap:2mm;line-height:1.7;border-top:1px dashed #999}
.kv b{text-align:left}
.terms{margin-top:2mm;font-size:2.6mm;line-height:1.5}.terms li{margin-inline-start:3mm}
.foot{text-align:center;font-size:2.7mm;margin-top:2mm}
.dep{border:.3mm solid #000;border-radius:1mm;padding:.5mm 1.5mm;margin-top:1.5mm}.dep .kv{border:0}
.dept{text-align:center;font-size:2.6mm;margin-top:1.5mm}
img.sar{height:.85em;vertical-align:-.05em}
${D}
</style>${f?`<style>${E(f)}</style>`:""}</head><body><main class="rd" data-doc="repair">
<div data-s="shop">${h?`<h1 data-k="shop">${a(h)}</h1>`:""}<div class="sub" data-k="title">${a("إيصال استلام جهاز")}</div></div>
<div data-s="code">${c.label.on_slip?`<div data-k="code">${X(e.label,c.label.code,i)}</div>`:""}<div class="no" data-k="no">${a(e.label)}</div></div>
<div data-s="info">${s("التاريخ",a(String(e.received_at||e.created_at||"").replace("T"," ").slice(0,16)),!0,"date")}
${s("العميل",a(e.customer_name),!1,"cust")}
${s("الجوال",a(e.customer_phone||""),!0,"phone")}
${s("الجهاز",a(e.device),!1,"dev")}
${s("العطل",a(e.issue||""),!1,"issue")}
${s("المرفقات",a(e.accessories||""),!1,"acc")}
${s("حالة الجهاز",a(e.device_condition||""),!1,"cond")}
${e.estimate?s("السعر التقريبي",y(_(e.estimate),n),!0,"est"):""}
${c.show_tech&&e.tech_name?s("الفني",a(e.tech_name),!1,"tech"):""}</div>
<div data-s="dep">${w?w.replace('<div class="dep">','<div class="dep" data-k="depbox">'):""}${A?`<div class="dept" data-k="depterms">${a(A)}</div>`:""}</div>
<div data-s="terms">${$.length?`<ol class="terms" data-k="terms">${$.map(g=>`<li>${a(g)}</li>`).join("")}</ol>`:""}</div>
<div data-s="foot"><div class="foot" data-k="foot">${a("احتفظ بهذا الإيصال لاستلام جهازك")}</div></div>
${H(f)}</main>
</body></html>`}function re(e,t,i={},{font400:d,font800:r,riyal:n="ر.س",width:p=58,design:b}={}){const c=O(b||C(i),"money"),f=i.shop_name_ar||i.shop_name_en||"",h=t.some(l=>Number(l.refund)>0),$=t.reduce((l,v)=>l+(Number(v.dep)||0)+(Number(v.refund)||0),0),s=t.reduce((l,v)=>l+(Number(v.fee)||0),0),m=t[0]&&t[0].at||"",o=(l,v,k,w="")=>v?`<div class="kv"${w?` data-k="${w}"`:""}><span>${a(l)}</span><b${k?' class="ltr"':""}>${v}</b></div>`:"",u={cash:"نقدي",card:"مدى / بطاقة",transfer:"تحويل"};return`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${a(e.label)}</title><style>
@page{margin:3mm 0}
${L(d,r)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Almarai,Tahoma,Arial,sans-serif;color:#000;width:${p<=58?48:72}mm;font-size:3.1mm}
.ltr{direction:ltr;unicode-bidi:isolate}
h1{font-size:4.2mm;text-align:center}.sub{text-align:center;font-size:3.4mm;font-weight:800;margin:1mm 0 2mm}
.kv{display:flex;justify-content:space-between;gap:2mm;line-height:1.7;border-top:1px dashed #999}
.big{font-size:4.4mm}
img.sar{height:.85em;vertical-align:-.05em}
${D}
.foot{text-align:center;font-size:2.7mm;margin-top:2mm}
</style>${c?`<style>${E(c)}</style>`:""}</head><body><main class="rd" data-doc="money">
<div data-s="shop">${f?`<h1 data-k="shop">${a(f)}</h1>`:""}<div class="sub" data-k="title">${a(h?"إيصال رد عربون":"إيصال قبض عربون")}</div></div>
<div data-s="info">${o("رقم الطلب",a(e.label),!0,"no")}
${o("التاريخ",a(String(m).replace("T"," ").slice(0,16)),!0,"date")}
${o("العميل",a(e.customer_name||""),!1,"cust")}
${o("الجهاز",a(e.device||""),!1,"dev")}</div>
<div data-s="money"><div data-k="methods">${t.map(l=>o(u[l.method]||l.method,y(_(Number(l.dep)||Number(l.refund)||0),n),!0)).join("")}</div>
${s?o("رسوم الفحص",y(_(s),n),!0,"fee"):""}
${o(h?"المبلغ المردود":"المبلغ المقبوض",y(_($),n),!0,"amt").replace('class="kv"','class="kv big"')}
${o("العربون المحفوظ الآن",y(_(j(e)),n),!0,"held")}
${t[0]&&t[0].by?o("الموظف",a(t[0].by),!1,"by"):""}</div>
<div data-s="foot"><div class="foot" data-k="foot">${a(h?"تم رد المبلغ للعميل":"العربون يُخصم من الفاتورة عند استلام الجهاز")}</div></div>
${H(c)}</main>
</body></html>`}export{ne as a,re as b,N as c,Y as d,ee as e,ie as l,de as r};
