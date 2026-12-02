/**
 * 供应商门户 (朱总 2026-11-30 design, step 2 built 2026-12-02): the rules a partner's sign-in and quote follow.
 * Nothing here touches the database.
 */

/** The next sign-in name of a supplier: its own code and a running number (STH2611001-1, -2 …); a name is never given twice. */
export function nextPartnerLogin(code: string, taken: (string | null | undefined)[]): string {
  const head = `${code.toUpperCase()}-`;
  const used = taken.map((t) => (t ?? "").toUpperCase()).filter((t) => t.startsWith(head)).map((t) => Number(t.slice(head.length))).filter((n) => Number.isInteger(n) && n > 0);
  return `${head}${(used.length ? Math.max(...used) : 0) + 1}`;
}

export interface PartnerQuoteLine { lineNo: number; price?: number | null; cannot?: boolean }
/**
 * What a partner typed for the machines of an inquiry, checked: every machine has either a price or "cannot repair",
 * a price is a positive amount, at least one machine is priced. Returns the priced lines.
 */
export function partnerQuoteLines(inquiryLines: { lineNo: number }[], typed: PartnerQuoteLine[]): { lineNo: number; unitPrice: number }[] {
  const out: { lineNo: number; unitPrice: number }[] = [];
  for (const l of inquiryLines) {
    const t = typed.find((x) => x.lineNo === l.lineNo);
    if (t?.cannot) continue;
    const price = Number(t?.price);
    if (!t || t.price == null || !Number.isFinite(price) || price <= 0) throw new Error(`PARTNER_QUOTE_LINE:${l.lineNo}`);
    out.push({ lineNo: l.lineNo, unitPrice: Math.round(price * 100) / 100 });
  }
  if (!out.length) throw new Error("PARTNER_QUOTE_NOTHING");
  return out;
}
