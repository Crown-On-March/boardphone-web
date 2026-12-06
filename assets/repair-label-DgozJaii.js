import{cq as A,ca as S,cN as B,cU as T,cV as L,cQ as D,cs as E,a as O}from"./receipt-CcuPNh5k.js";import{r as v,L as _,h as x,l as H,M as C}from"./repairs-BCf9Vwqn.js";const a=e=>String(e??"").replace(/[&<>"']/g,t=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"})[t]),g=e=>(Math.round(Number(e)||0)/100).toFixed(2).replace(/\.00$/,""),F=e=>{const t=String(e||"").match(/^(\d{4})-(\d{2})-(\d{2})/);return t?`${t[3]}/${t[2]}`:""},R=e=>String(e||"").replace(" ","T").slice(11,16),I=e=>{const t=String(e||"").replace(/\D/g,"");return t.length>=4?`•••• ${t.slice(-4)}`:""},w=e=>{const t=O(e||{});return t&&typeof t.labels=="object"&&t.labels&&!Array.isArray(t.labels)?t.labels:{}};function z(e={}){const t=w(e),i=A(t.paper);if(i.all)return i;const c=v(e.repair_settings).label,l=_[c.size]||_["38x25"];return A({...i,size:"custom",w:c.size==="custom"?c.w:l.w,h:c.size==="custom"?c.h:l.h})}function G(e){if(e&&(e.repair_settings!==void 0||e.sales_rules!==void 0)){const c=z(e);return{w:c.w,h:c.h}}const t=v(e).label,i=_[t.size]||_["38x25"];return t.size==="custom"?{w:t.w,h:t.h}:{w:i.w,h:i.h}}const k=(e,t)=>`${e?`@font-face{font-family:Almarai;font-weight:400;src:url(${e})}`:""}${t?`@font-face{font-family:Almarai;font-weight:700 800;src:url(${t})}`:""}`,P=(e,t,i,c="")=>{const l=(t==="qr"||t==="both")&&i?`<div class="qr">${i(e)}</div>`:"",n=t!=="qr"||!i?`<div class="bars">${S(e,"code128")}</div>`:"";return`<div class="code ${c}">${n}${l}</div>`};function Q(e,t={},{qrSvg:i}={}){const c=v(t.repair_settings),l=c.label,n=l.show,p=z(t),m=t.shop_name_ar||t.shop_name_en||"",u=e.received_at||e.created_at||"",f=[n.name&&e.customer_name,n.phone?e.customer_phone:n.phone4?I(e.customer_phone):""].filter(Boolean),r=[n.device&&e.device,n.issue&&e.issue].filter(Boolean),h=[n.tech&&e.tech_name,n.passcode&&e.passcode?`🔑 ${e.passcode}`:""].filter(Boolean),o={};if(n.shop&&m&&(o.shop={html:a(m),text:m}),n.date&&u){const s=F(u)+(p.h>=40?" "+R(u):"");o.date={html:a(s),text:s,ltr:!0}}c.deposit.show.label&&x(e)>0&&(o.dep={html:'<span class="dep">عربون ✓</span>',text:"عربون ✓ "}),f.length&&(o.who={html:f.map((s,d)=>d?`<bdi class="ltr">${a(s)}</bdi>`:a(s)).join(" · "),text:f.join(" · ")}),r.length&&(o.dev={html:r.map(a).join(" · "),text:r.join(" · ")}),h.length&&(o.extra={html:h.map(a).join(" · "),text:h.join(" · ")});const b=String(e.label||"");if(b){const s=(l.code==="qr"||l.code==="both")&&i?`<div class="qr">${i(b)}</div>`:"",d=l.code!=="qr"||!i?`<div class="bars">${S(b,"code128",{quiet:0})}</div>`:"";o.barcode={kind:"code",html:d+s},o.no={html:a(b),text:b,ltr:!0}}return o}function U(e,t,i){var p;const c=B(t),l=Object.fromEntries(Object.keys(i).map(m=>[m,!0])),n=T("repair",l,c,{code:v(e.repair_settings).label.code});return L((p=w(e).layouts)==null?void 0:p.repair,n,c,l)}function J(e,t={},{qrSvg:i,font400:c,font800:l,copies:n,preview:p}={}){const m=v(t.repair_settings).label,u=w(t),f=z(t),r=p?{...f,rotate:0}:f,h=Q(e,t,{qrSvg:i}),o=D(r,U(t,r,h),h),b=Math.max(1,Math.min(5,Number(n??m.copies)||1)),s=d=>Number.isFinite(Number(u[d]))?Math.min(10,Math.max(-10,Number(u[d]))):0;return E(r,Array(b).fill(o),{dx:p?0:s("dx"),dy:p?0:s("dy"),font400:c,font800:l,title:e.label,preview:p})}function K(e,t={},{qrSvg:i,font400:c,font800:l,riyal:n="ر.س",width:p=58}={}){const m=v(t.repair_settings),u=t.shop_name_ar||t.shop_name_en||"",f=String(m.terms||"").replace(/\{warranty_days\}/g,String(m.warranty_days)).split(`
`).map($=>$.trim()).filter(Boolean),r=($,N,M)=>N?`<div class="kv"><span>${a($)}</span><b${M?' class="ltr"':""}>${N}</b></div>`:"",h=m.deposit,o=h.show.slip?x(e):0,b=H(e).filter($=>Number($.dep)>0),s=b[b.length-1],d=[...new Set(b.map($=>C[$.method]||$.method))].join(" + "),y=Number(e.estimate)||0,q=o>0?`<div class="dep">${r("العربون المدفوع",`${g(o)} ${n}`,!0)}${r("طريقة الدفع",a(`${d}${s&&s.at?` · ${String(s.at).replace("T"," ").slice(5,16)}`:""}`))}${y>o?r("المتبقي التقريبي",`${g(y-o)} ${n}`,!0):""}</div>`:"",j=o>0&&h.terms?`العربون يُخصم من الفاتورة عند الاستلام${h.cancel==="fee"||h.cancel==="ask"?`، وعند إلغاء الطلب يُرد بعد خصم رسوم الفحص ${h.fee} ريال`:""}.`:"";return`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${a(e.label)}</title><style>
@page{margin:3mm 0}
${k(c,l)}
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
</style></head><body>
${u?`<h1>${a(u)}</h1>`:""}<div class="sub">${a("إيصال استلام جهاز")}</div>
${m.label.on_slip?`${P(e.label,m.label.code,i)}`:""}<div class="no">${a(e.label)}</div>
${r("التاريخ",a(String(e.received_at||e.created_at||"").replace("T"," ").slice(0,16)),!0)}
${r("العميل",a(e.customer_name))}
${r("الجوال",a(e.customer_phone||""),!0)}
${r("الجهاز",a(e.device))}
${r("العطل",a(e.issue||""))}
${r("المرفقات",a(e.accessories||""))}
${r("حالة الجهاز",a(e.device_condition||""))}
${e.estimate?r("السعر التقريبي",`${g(e.estimate)} ${n}`,!0):""}
${m.show_tech&&e.tech_name?r("الفني",a(e.tech_name)):""}
${q}${j?`<div class="dept">${a(j)}</div>`:""}
${f.length?`<ol class="terms">${f.map($=>`<li>${a($)}</li>`).join("")}</ol>`:""}
<div class="foot">${a("احتفظ بهذا الإيصال لاستلام جهازك")}</div>
</body></html>`}function W(e,t,i={},{font400:c,font800:l,riyal:n="ر.س",width:p=58}={}){const m=i.shop_name_ar||i.shop_name_en||"",u=t.some(s=>Number(s.refund)>0),f=t.reduce((s,d)=>s+(Number(d.dep)||0)+(Number(d.refund)||0),0),r=t.reduce((s,d)=>s+(Number(d.fee)||0),0),h=t[0]&&t[0].at||"",o=(s,d,y)=>d?`<div class="kv"><span>${a(s)}</span><b${y?' class="ltr"':""}>${d}</b></div>`:"",b={cash:"نقدي",card:"مدى / بطاقة",transfer:"تحويل"};return`<!doctype html><html dir="rtl" lang="ar"><head><meta charset="utf-8"><title>${a(e.label)}</title><style>
@page{margin:3mm 0}
${k(c,l)}
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:Almarai,Tahoma,Arial,sans-serif;color:#000;width:${p<=58?48:72}mm;font-size:3.1mm}
.ltr{direction:ltr;unicode-bidi:isolate}
h1{font-size:4.2mm;text-align:center}.sub{text-align:center;font-size:3.4mm;font-weight:800;margin:1mm 0 2mm}
.kv{display:flex;justify-content:space-between;gap:2mm;line-height:1.7;border-top:1px dashed #999}
.big{font-size:4.4mm}
img.sar{height:.85em;vertical-align:-.05em}
.foot{text-align:center;font-size:2.7mm;margin-top:2mm}
</style></head><body>
${m?`<h1>${a(m)}</h1>`:""}<div class="sub">${a(u?"إيصال رد عربون":"إيصال قبض عربون")}</div>
${o("رقم الطلب",a(e.label),!0)}
${o("التاريخ",a(String(h).replace("T"," ").slice(0,16)),!0)}
${o("العميل",a(e.customer_name||""))}
${o("الجهاز",a(e.device||""))}
${t.map(s=>o(b[s.method]||s.method,`${g(Number(s.dep)||Number(s.refund)||0)} ${n}`,!0)).join("")}
${r?o("رسوم الفحص",`${g(r)} ${n}`,!0):""}
<div class="big">${o(u?"المبلغ المردود":"المبلغ المقبوض",`${g(f)} ${n}`,!0)}</div>
${o("العربون المحفوظ الآن",`${g(x(e))} ${n}`,!0)}
${t[0]&&t[0].by?o("الموظف",a(t[0].by)):""}
<div class="foot">${a(u?"تم رد المبلغ للعميل":"العربون يُخصم من الفاتورة عند استلام الجهاز")}</div>
</body></html>`}export{J as a,W as b,z as c,Q as d,U as e,G as l,K as r};
