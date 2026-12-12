/**
 * 一台设备一个总价 (朱总 2026-12-12: "报价单、发票，按照每一个设备的维修总价来报，在前面的 description 里写清楚供货内容，
 * 例如轴承更换、线圈更换、风叶更换等，但是后面的价格是针对这 3 项一起的总价。这样有助于客户自己在 ERP 系统里完成对应关系").
 * The customer's ERP holds one entry per machine sent for repair, so the papers we hand them carry one priced row per
 * machine: what is done is listed in the description, the price is the total of it. Inside, the lines stay as they were
 * typed — each with its own price and cost — so the margin of each piece of work is still known.
 *
 * Pure: the same grouping serves the quotation, the order confirmation, the invoice and the tax invoice at the moment
 * it is issued.
 */
export type GroupLine = {
  lineNo: number; assetCode?: string | null; description: string; descriptionLocal?: string | null;
  qty: number; unit: string; unitPrice: number; amount: number; leadDays?: number | null; customerDocNo?: string | null; sku?: string | null;
};
export type MachineLabel = { name?: string | null; serial?: string | null };
export type PrintedLine = {
  lineNo: number; assetCode: string | null; grouped: boolean;
  /** English wording — a grouped row: the machine, then one "– …" line per piece of work */
  description: string;
  /** Thai wording, when every piece of work has one */
  descriptionLocal: string | null;
  /** both languages in one block — the machine once, each piece of work as "– English  ไทย" */
  both: string;
  qty: number; unit: string; unitPrice: number; amount: number; leadDays: number | null; customerDocNo: string | null; sku: string | null;
};

const ATH = /\bATH\d{6,}\b/;
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
/** The machine a line is for: its own field, or — as on the rewinding quotations — the ATH number written in its wording. */
export const machineOf = (l: { assetCode?: string | null; description?: string | null }): string | null => l.assetCode?.trim() || (l.description ?? "").match(ATH)?.[0] || null;

/** One piece of work as an item under its machine: one line, without the machine's own number and the customer's slip number (both stand once on the row). */
function item(text: string, drop: (string | null | undefined)[]): string {
  let s = text.replace(/\s*\n\s*/g, " · ");
  for (const d of drop) if (d && d.trim()) s = s.split(d.trim()).join("");
  return s.replace(/(\s*[·,;|]\s*){2,}/g, " · ").replace(/^[\s·,;|]+|[\s·,;|]+$/g, "").replace(/\s{2,}/g, " ");
}
const qtyNote = (l: GroupLine) => (Number(l.qty) === 1 ? "" : ` × ${Number(l.qty)} ${l.unit}`.trimEnd());

/**
 * Lines → the rows a customer paper prints. Two or more lines for the same machine become one row: qty 1, the price is
 * their total, the longest lead time, the customer's own document number(s) once. A machine with a single line, and a
 * line for no machine (goods, transport), print as typed. Rows are numbered again from 1 in the order of first appearance.
 */
export function byMachine(lines: GroupLine[], machines: Map<string, MachineLabel> = new Map(), group = true): PrintedLine[] {
  const sorted = [...lines].sort((a, b) => a.lineNo - b.lineNo);
  const groups = new Map<string, GroupLine[]>();
  for (const l of sorted) { const m = machineOf(l); if (m) groups.set(m, [...(groups.get(m) ?? []), l]); }
  const out: PrintedLine[] = [];
  const done = new Set<string>();
  for (const l of sorted) {
    const m = machineOf(l);
    const g = m ? groups.get(m)! : [l];
    if (!m || g.length < 2 || !group) {
      out.push({ lineNo: out.length + 1, assetCode: m, grouped: false, description: l.description, descriptionLocal: l.descriptionLocal ?? null,
        both: [l.descriptionLocal && l.descriptionLocal !== l.description ? l.descriptionLocal : "", l.description].filter(Boolean).join("\n"),
        qty: Number(l.qty), unit: l.unit, unitPrice: Number(l.unitPrice), amount: Number(l.amount), leadDays: l.leadDays ?? null, customerDocNo: l.customerDocNo?.trim() || null, sku: l.sku ?? null });
      continue;
    }
    if (done.has(m)) continue;
    done.add(m);
    const label = machines.get(m);
    const docs = [...new Set(g.map((x) => x.customerDocNo?.trim()).filter((x): x is string => !!x))];
    const drop = [m, ...docs];
    // the machine heads the row: what it is on one line, its serial number and our number on the next — never a number left alone at a line's end
    const head = [label?.name?.trim(), [label?.serial ? `SN ${label.serial}` : "", m].filter(Boolean).join(" · ")].filter(Boolean).join("\n");
    const enText = g.map((x) => item(x.description, drop));
    const thText = g.map((x) => (x.descriptionLocal?.trim() ? item(x.descriptionLocal, drop) : ""));
    const en = g.map((x, i) => enText[i] + qtyNote(x));
    const allThai = g.every((x) => x.descriptionLocal && x.descriptionLocal.trim());
    const th = g.map((x, i) => (thText[i] ? thText[i] + qtyNote(x) : ""));
    const uniq = (a: string[]) => a.filter((x, i) => x && a.indexOf(x) === i);
    // both languages on one item line; a quantity is said once, at its end
    const pairs = uniq(g.map((x, i) => [enText[i], thText[i] && thText[i] !== enText[i] ? thText[i] : ""].filter(Boolean).join("  ") + qtyNote(x)));
    const total = r2(g.reduce((s, x) => s + Number(x.amount), 0));
    const leads = g.map((x) => x.leadDays).filter((x): x is number => x != null);
    const units = [...new Set(g.map((x) => x.unit))];
    out.push({ lineNo: out.length + 1, assetCode: m, grouped: true,
      description: [head, ...uniq(en).map((x) => `– ${x}`)].join("\n"),
      descriptionLocal: allThai ? [head, ...uniq(th).map((x) => `– ${x}`)].join("\n") : null,
      both: [head, ...pairs.map((x) => `– ${x}`)].join("\n"),
      // one machine, one job: the unit the lines share when every line is a single one of it, else "job"
      qty: 1, unit: units.length === 1 && g.every((x) => Number(x.qty) === 1) ? units[0] : "job", unitPrice: total, amount: total,
      leadDays: leads.length ? Math.max(...leads) : null, customerDocNo: docs.join(", ") || null, sku: null });
  }
  return out;
}
/** True when grouping changed nothing a total is made of — the papers may print the grouped rows. Sub-cent amounts could differ; then the lines print as typed. */
export function sameTotal(lines: { qty: number; unitPrice: number }[], printed: { qty: number; unitPrice: number }[]): boolean {
  const sum = (a: { qty: number; unitPrice: number }[]) => r2(a.reduce((s, l) => s + r2(Number(l.qty) * Number(l.unitPrice)), 0));
  return Math.abs(sum(lines) - sum(printed)) < 0.005;
}
