/**
 * 报价单上的工期 (朱总 2026-12-12: 型号在「描述」里已经有了，SKU 一栏是重复的 — "下一次可以改成工期是多久（从出库那天开始，
 * 多久可以修好送回）"; "报价单的内容要更加有效，重复的内容请减少"). The quotation's third column says how long, not the
 * part number once more. What the customer reads, kept here so it is one wording everywhere and can be tested.
 */
const squash = (s: string) => s.toUpperCase().replace(/[^A-Z0-9฀-๿一-鿿]/g, "");

/** One line's cell: "15 days / 15 วัน", a dash when nobody wrote a lead time, 现货 when it is 0 (朱总 2026-12-16: "0 天" 改印「现货」). */
export const IN_STOCK = "In stock\nมีสินค้าพร้อมส่ง";
export function leadCell(days: number | null | undefined): string {
  return days == null ? "—" : days === 0 ? IN_STOCK : `${days} ${days === 1 ? "day" : "days"}\n${days} วัน`;
}
/**
 * What the days count from — said once under the table, only for the kinds of line this quotation has.
 * Machine work: from the day the machine leaves the customer until it is back, repaired. Goods: from the customer's order.
 * A line is machine work when it names a machine — in its own field or, as on the rewinding quotations, as an ATH
 * number in its wording — or when the order itself is about machines (`orderHasMachines`).
 */
export function isMachineWork(l: { assetCode?: string | null; description?: string | null }, orderHasMachines = false): boolean {
  return orderHasMachines || !!l.assetCode || /\bATH\d{6,}\b/.test(l.description ?? "");
}
export function leadTerms(lines: { leadDays?: number | null; assetCode?: string | null; description?: string | null }[], orderHasMachines = false): string {
  // a line in stock (0) needs no "counted from": its cell says so already
  const timed = lines.filter((l) => l.leadDays != null && l.leadDays > 0);
  if (!timed.length) return lines.some((l) => l.leadDays === 0) ? "In stock: delivered after receipt of your purchase order.\nมีสินค้าพร้อมส่ง: จัดส่งหลังได้รับใบสั่งซื้อ" : "To be confirmed with your order\nยืนยันเมื่อได้รับคำสั่งซื้อ";
  const out: string[] = [];
  if (timed.some((l) => isMachineWork(l, orderHasMachines))) out.push("Repair work: counted from the day the equipment leaves your site until it is returned to you, repaired.", "งานซ่อม: นับจากวันที่เครื่องออกจากสถานที่ของท่าน จนถึงวันที่ส่งคืนเครื่องที่ซ่อมแล้ว");
  if (timed.some((l) => !isMachineWork(l, orderHasMachines))) out.push("Goods: counted from the receipt of your purchase order.", "สินค้า: นับจากวันที่ได้รับใบสั่งซื้อ");
  return out.join("\n");
}
/** The part number is printed under the description only when the description does not already say it. */
export function descWithSku(desc: string, sku: string | null | undefined): string {
  const code = (sku ?? "").trim();
  return !code || squash(desc).includes(squash(code)) ? desc : `${desc}\nSKU ${code}`;
}
/** Where we deliver: the plant when the order names one that is not simply the customer's own name; otherwise "your site" — the customer's name stands at the top of the page already. */
export function deliverTo(plantName: string | null | undefined, customerNames: (string | null | undefined)[]): [string, string] {
  const p = (plantName ?? "").trim();
  return p && !customerNames.some((n) => n && squash(n) === squash(p)) ? [`Delivered to your plant: ${p}`, `ส่งถึงโรงงานของท่าน: ${p}`] : ["Delivered to your site", "ส่งถึงสถานที่ของท่าน"];
}
/**
 * 客户单据编号 (鼎亨 2026-12-12 "出库单一般都会有这个单据编号，可以加进去一下，让我知道那单是那单"): the customer's own
 * number stands under the line, labelled — unless the wording of the line already carries it.
 */
export function withCustomerDoc(desc: string, docNo: string | null | undefined): string {
  const no = (docNo ?? "").trim();
  return !no || squash(desc).includes(squash(no)) ? desc : `${desc}\nYour doc. no. ${no}`;
}

/** 客户料号 under the line of the machine it belongs to, on the papers the customer gets (朱总 2026-12-19) — once, and only when there is one. */
export function withPartNo(desc: string, partNo: string | null | undefined): string {
  const no = (partNo ?? "").trim();
  return !no || squash(desc).includes(squash(no)) ? desc : `${desc}\nCustomer Part No. ${no}`;
}
/** The customer's request / inquiry numbers as extra lines of a reference cell; nothing when there are none. */
export function refLines(refs: { requestNos: string[]; inquiryNos: string[] }): string[] {
  return [...refs.requestNos.map((x) => `Request No. ${x}`), ...refs.inquiryNos.map((x) => `Inquiry No. ${x}`)];
}
