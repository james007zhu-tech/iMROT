/**
 * 送货面单 (朱总 2026-12-28): one A5 sticker per package of a DNTH, in the manner of a courier waybill — the consignee and
 * the goods in large type, then every number the customer's store asks for (their PO, their inquiry, their goods-receipt
 * number, our order, the delivery note), the package count, a place to sign and a QR that opens the DNTH for our own
 * people. Everything is taken from the delivery note and its order; nothing is typed again and no price is shown.
 * The descriptions are the delivery note's own, so a resold line reads here exactly as the customer already sees it.
 * Pure: data in, one complete HTML document out (rule 124).
 */
export type LabelLine = { description: string; qty: number; assetCode?: string; serial?: string; /** a machine is named by what it is (make and model, else its kind); the note's wording follows in small type */ machine?: string };
export type LabelData = {
  dnNo: string; orderNo: string; deliverOn: string; driver?: string;
  customer: string; plant?: string; address?: string; contact?: string; phone?: string;
  customerPo?: string; customerRfq?: string; customerGr?: string;
  lines: LabelLine[]; packages: number;
  sender: { name: string; address: string; phone: string }; logo: string; qr: string; back?: string;
};

export const MAX_PACKAGES = 50, MAX_LINES = 8;
export const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const packagesOf = (n: unknown) => { const v = Math.floor(Number(n)); return Number.isFinite(v) ? Math.min(Math.max(v, 1), MAX_PACKAGES) : 1; };
/** The goods are set as large as they fit: one line reads from across a store, eight still fit the box. */
export const goodsPt = (lines: number, longest: number) => (lines <= 1 ? (longest <= 24 ? 25 : longest <= 40 ? 19 : 15) : lines === 2 ? (longest <= 34 ? 18 : 14) : lines <= 4 ? 13 : 10.5);
/** The consignee's name is the largest thing on the label, and never runs past two lines. */
export const namePt = (len: number) => (len <= 28 ? 25 : len <= 40 ? 20 : len <= 60 ? 16 : 13);

const CSS = `@page{size:148mm 210mm;margin:0}*{box-sizing:border-box;margin:0;padding:0}
html,body{background:#fff}body{font-family:Helvetica,Arial,"Liberation Sans","Noto Sans SC","Noto Sans CJK SC","Noto Sans Thai",Sarabun,sans-serif;color:#0B2D53;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.bar{display:flex;gap:10px;align-items:center;padding:10px 14px;background:#F2F6FB;border-bottom:1px solid #c9d6e6;font-size:14px}.bar a,.bar button{font:inherit;font-weight:700;color:#0B2D53;background:#fff;border:1px solid #0B2D53;border-radius:8px;padding:8px 14px;text-decoration:none;cursor:pointer}.bar button{background:#0B2D53;color:#fff}.bar span{color:#44566c}
.lab{width:148mm;height:210mm;padding:5mm;display:flex;flex-direction:column;overflow:hidden;page-break-after:always;break-after:page;margin:0 auto}.lab:last-child{page-break-after:auto;break-after:auto}
.box{border:0.6mm solid #0B2D53}.row{display:flex}
.head{align-items:center;justify-content:space-between;padding-bottom:3mm}.head img{height:13mm}.title{font-size:10pt;font-weight:700;letter-spacing:.3pt;text-align:right}.title small{display:block;font-size:8pt;font-weight:400;color:#44566c}
.dn{flex:1;padding:2.5mm 3mm;min-width:0}.cap{white-space:nowrap;font-size:7.5pt;color:#44566c;font-weight:700;text-transform:uppercase;letter-spacing:.3pt}.cap span{font-weight:400;letter-spacing:0}
.mono{font-family:"Courier New","Liberation Mono",monospace;font-weight:700}
.pk{width:36mm;border-left:0.6mm solid #0B2D53;padding:2.5mm 3mm;text-align:center;background:#0B2D53;color:#fff}.pk .cap{color:#cfe0f5}
.to{padding:3mm;border-top:0}.to .name{font-weight:700;line-height:1.1;margin:1mm 0 1.5mm;overflow-wrap:anywhere}.to .l{font-size:11.5pt;line-height:1.35;overflow-wrap:anywhere}
.goods{padding:3mm;border-top:0;flex:1;min-height:0;overflow:hidden}.g{display:flex;justify-content:space-between;align-items:baseline;gap:4mm;font-weight:700;line-height:1.12;margin-top:1.2mm}.g .d{overflow-wrap:anywhere;min-width:0}.g .q{white-space:nowrap}.sub{font-size:9.5pt;font-weight:400;margin-top:.3mm}.gap{display:inline-block;margin-right:4mm}.more{font-size:9.5pt;margin-top:1.5mm;color:#44566c}
.refs{display:grid;grid-template-columns:1fr 1fr;border-top:0}.ref{padding:1.9mm 3mm;border-top:0.3mm solid #0B2D53;min-width:0}.ref:nth-child(odd){border-right:0.3mm solid #0B2D53}.ref:nth-child(-n+2){border-top:0}
.ref .val{font-size:14pt;font-weight:700;margin-top:.6mm;font-family:"Courier New","Liberation Mono",monospace;min-height:5mm;overflow-wrap:anywhere}.ref .val.long{font-size:10.5pt}
.foot{padding-top:3mm;gap:3mm;align-items:stretch}.foot img{width:25mm;height:25mm;display:block}.sign{flex:1;padding:2.5mm 3mm;display:flex;flex-direction:column;justify-content:space-between}
.sign .ln{border-bottom:0.3mm solid #0B2D53;height:9mm}.from{width:47mm;font-size:6.6pt;line-height:1.4;color:#44566c}.from b{color:#0B2D53;font-size:7.4pt}
@media screen{body{background:#e9eef5}.lab{background:#fff;margin:14px auto;box-shadow:0 2px 10px rgba(11,45,83,.18)}}
@media print{.bar{display:none}}`;

const ref = (en: string, zh: string, v?: string) => `<div class="ref"><div class="cap">${en} <span>${zh}</span></div><div class="val${(v ?? "").length > 18 ? " long" : ""}">${esc(v)}</div></div>`;

function one(d: LabelData, i: number): string {
  const shown = d.lines.slice(0, MAX_LINES), rest = d.lines.length - shown.length;
  const pt = goodsPt(shown.length, Math.max(0, ...shown.map((l) => (l.machine ?? l.description).length)));
  const goods = shown.map((l) => `<div class="g" style="font-size:${pt}pt"><div class="d">${esc(l.machine ?? l.description)}${l.machine && l.description && l.description !== l.machine ? `<div class="sub">${esc(l.description)}</div>` : ""}${l.assetCode || l.serial ? `<div class="sub">${l.assetCode ? `<span class="mono gap">${esc(l.assetCode)}</span>` : ""}${l.serial ? `<span class="gap">S/N <span class="mono">${esc(l.serial)}</span></span>` : ""}</div>` : ""}</div><div class="q">× ${esc(l.qty)}</div></div>`).join("");
  return `<section class="lab">
<div class="row head"><img src="${esc(d.logo)}" alt="DCiT"><div class="title">DELIVERY LABEL 送货面单<small>${esc(d.sender.name)}</small></div></div>
<div class="row box"><div class="dn"><div class="cap">Delivery note <span>送货单</span></div><div class="mono" style="font-size:22pt;margin-top:.5mm">${esc(d.dnNo)}</div></div>
<div class="pk"><div class="cap">Package <span>件数</span></div><div style="font-size:24pt;font-weight:700;margin-top:.3mm">${i} / ${d.packages}</div></div></div>
<div class="box to"><div class="cap">Deliver to <span>收货人</span></div><div class="name" style="font-size:${namePt(d.customer.length)}pt">${esc(d.customer)}</div>
${d.plant ? `<div class="l"><b>${esc(d.plant)}</b></div>` : ""}${d.address ? `<div class="l">${esc(d.address)}</div>` : ""}${d.contact || d.phone ? `<div class="l">${d.contact ? `<span class="gap">Attn: ${esc(d.contact)}</span>` : ""}${d.phone ? `<span class="gap">Tel: ${esc(d.phone)}</span>` : ""}</div>` : ""}</div>
<div class="box goods"><div class="cap">Goods <span>货物</span></div>${goods}${rest > 0 ? `<div class="more">+ ${rest} more — see the delivery note 其余见送货单</div>` : ""}</div>
<div class="box refs">${ref("Customer PO No.", "客户订单号", d.customerPo)}${ref("Customer RFQ No.", "客户询价号", d.customerRfq)}${ref("Customer GR No.", "客户入库单号", d.customerGr)}${ref("Our order", "我方业务单", d.orderNo)}${ref("Delivery date", "送货日期", d.deliverOn)}${ref("Delivered by", "送货人", d.driver)}</div>
<div class="row foot"><div style="text-align:center"><img src="${esc(d.qr)}" alt=""><div class="cap" style="margin-top:1mm">DCiT scan <span>扫码登记签收</span></div></div>
<div class="box sign"><div class="cap">Received by <span>签收人 / 日期</span></div><div class="ln"></div><div class="cap" style="font-weight:400;text-transform:none">Name · signature · date</div></div>
<div class="from"><b>${esc(d.sender.name)}</b><br>${esc(d.sender.address)}<br>${esc(d.sender.phone)}</div></div>
</section>`;
}

/** The whole document: a bar that is not printed (back, print) and one A5 page per package. */
export function labelHtml(d: LabelData, bar: { back: string; print: string; hint: string }): string {
  const n = packagesOf(d.packages), data = { ...d, packages: n };
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(d.dnNo)} label</title><style>${CSS}</style></head><body>
<div class="bar">${d.back ? `<a href="${esc(d.back)}">← ${esc(bar.back)}</a>` : ""}<button type="button" onclick="window.print()">${esc(bar.print)}</button><span>${esc(bar.hint)}</span></div>
${Array.from({ length: n }, (_, i) => one(data, i + 1)).join("\n")}
</body></html>`;
}
