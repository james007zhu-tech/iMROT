/**
 * 单据链的数据 — which papers an order holds, which step is next, which can be done now and where, as this reader may
 * see it. One answer for the strip on every page (`OrderChain`, which adds the PDF buttons) and for the "接下来可以"
 * buttons under a save (`NextStep`). Kept free of the papers, the seal and the file store on purpose: it is loaded by
 * every page that shows a ✓ (the build of 2026-12-23 ran out of memory when NextStep pulled OrderChain → seal in).
 */
import { beforeAcceptance } from "@/lib/early-invoice";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { localIso } from "@/lib/dates";
import { chainOf, chainStepHref, type ChainKey, type ChainSlot } from "@/lib/doc-chain";
import { pathAllows } from "@/lib/caps";
import { advanceOf, missingExportDocs, requiredExportDocs, type TradeTerms } from "@/lib/export";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, mayOpenOrder } from "@/server/scope";

/** The chain of one order as this reader may see it: which papers exist, which step is next, which can be done now and where. One place — the strip (`OrderChain`) and the "what next" buttons under a save (`NextStep`) read the same answer. */
export async function orderChainSlots(no: string): Promise<{ no: string; slots: ChainSlot[]; intl: boolean; billedEarly: boolean } | null> {
  const [o, me, u] = await Promise.all([
    prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, no: true, status: true, mode: true, tradeTerms: true, simpleFlow: true, quoteConfirmedAt: true, customerRef: true, attachments: true, acceptance: { select: { acceptedAt: true } }, documents: { where: { voidedAt: null }, orderBy: { issuedAt: "asc" }, select: { no: true, type: true, issuedAt: true } } } }),
    currentEmployee(), getTranslations("ui"),
  ]);
  if (!o || !(await mayOpenOrder(me, o.id))) return null; // an order outside the person's range shows nothing of itself
  const poFile = ((o.attachments as { name: string; kind: string }[] | null) ?? []).find((a) => a.kind === "PO")?.name;
  // 国际贸易 (朱总 2026-11-30): which receipts are the advance, whether it is in, and whether the customs papers are all on the order
  const intl = o.mode === "INTERNATIONAL_TRADE";
  let advance: { asked: boolean; nos: string[]; open?: boolean } | undefined, customs: string | null = null, settled: string | null = null;
  if (intl) {
    const tt = o.tradeTerms as TradeTerms | null;
    const pfNo = o.documents.find((d) => d.type === "PF")?.no;
    const iv = pfNo ? await prisma.invoice.findUnique({ where: { no: pfNo }, select: { amountDue: true, paidAt: true, receipts: { where: { voidedAt: null }, orderBy: { receivedAt: "asc" }, select: { no: true, settledAmount: true } } } }) : null;
    const due = iv ? advanceOf(Number(iv.amountDue), tt?.advancePct) : 0;
    const nos: string[] = []; let got = 0;
    for (const r of iv?.receipts ?? []) { if (due <= 0 || got >= due - 0.004) break; nos.push(r.no); got += Number(r.settledAmount); }
    advance = { asked: Number(tt?.advancePct ?? 0) > 0, nos, open: due > 0 && got < due - 0.004 };
    if (iv?.paidAt && (iv.receipts.length - nos.length) === 0) settled = u("paidInFull"); // paid in one go: nothing is left for a balance receipt
    const need = requiredExportDocs(tt?.incoterm), missing = missingExportDocs(tt?.incoterm, o.attachments as { kind?: string }[] | null);
    customs = missing.length ? null : `${need.length}/${need.length}`;
  }
  // 自修 (朱总 2026-12-23): while the repair is under way and a part of the inspection is short on the shelf, the purchase
  // is what the order waits for — the inquiry first, then the order, then taking the goods in. Nothing short: straight to the repair.
  let need: ChainKey[] | undefined;
  if (o.mode === "REPAIR" && o.status === "IN_PROGRESS" && !o.documents.some((d) => d.type === "RP" || d.type === "OB")) {
    const has = (t: string) => o.documents.some((d) => d.type === t);
    const ins = await prisma.inspection.findMany({ where: { serviceOrderId: o.id, draft: false }, select: { needs: true } });
    const rows = ins.flatMap((x) => ((x.needs as unknown[] | null) ?? []) as never[]);
    if (rows.length) {
      // the shelf, read here directly (a part named by its number; a free-hand row cannot be checked and never makes a step due) —
      // this file is read under every ✓ of a save, so it stays light: nothing of the papers, the seal or the file store is imported
      const want = new Map<string, number>();
      for (const r of rows as { kind?: string; partSku?: string; qty?: number }[]) if (r.kind === "PART" && r.partSku) want.set(r.partSku.trim(), (want.get(r.partSku.trim()) ?? 0) + Number(r.qty ?? 0));
      const parts = want.size ? await prisma.part.findMany({ where: { sku: { in: [...want.keys()] } }, select: { id: true, sku: true } }) : [];
      const moved = parts.length ? await prisma.stockMovement.groupBy({ by: ["partId", "direction"], where: { partId: { in: parts.map((x) => x.id) } }, _sum: { qty: true } }) : [];
      const onHand = (id: string) => moved.filter((m) => m.partId === id).reduce((n, m) => n + (m.direction === "IN" ? 1 : -1) * Number(m._sum.qty ?? 0), 0);
      const short = [...want].some(([sku, qty]) => { const part = parts.find((x) => x.sku === sku); return !part || onHand(part.id) < qty; });
      if (short) need = !has("PR") && !has("PO") ? ["PR"] : !has("PO") ? ["PO"] : !has("IB") ? ["IB"] : undefined;
    }
  }
  const slots = chainOf(o.mode, o.documents.map((d, i) => (docTypeAllowed(me, d.type) ? { no: d.no, type: d.type, date: localIso(d.issuedAt)?.slice(0, 10) } : { no: `·${i}`, type: d.type, hidden: true, date: ["TI", "IV", "RC", "CN"].includes(d.type) ? undefined : localIso(d.issuedAt)?.slice(0, 10) })), {
    // an export order's customerRef is the customer's inquiry number from the start: under 客户确认 it would read as a PO, so the step only says it is confirmed
    customerPo: o.quoteConfirmedAt ? (intl ? poFile || u("pfConfirmed") : o.simpleFlow ? u("poAgreed") : o.customerRef || poFile || u("poConfirmed")) : null,
    acceptance: o.acceptance ? (localIso(o.acceptance.acceptedAt)?.slice(0, 10) ?? u("step_accept")) : null,
    simple: o.simpleFlow, advance, customs, need,
  });
  if (settled) { const rc = slots.find((x) => x.key === "RC"); if (rc && !rc.docs.length) { rc.docs = [{ no: settled, type: "RC" }]; rc.done = true; rc.next = false; } }
  // 朱总 2026-12-22 "走到 OBTH 后，断掉了，进不到送货 DNTH": the chain said 下一步 on a box nobody could press. The step
  // that is next leads to its page — for whoever may open that page.
  // 朱总 2026-12-23: the same for 合作维修 and 自修 — and the optional steps that can be done now (询价, 采购, 入库, 出库 …) are ways in too
  // outside 合作维修 the purchase goes on where it already stands: the POTH is raised from the order's inquiry, the goods are taken in on the POTH
  // 合作维修 (朱总 2026-12-28): the boxes say what happens there — the machine is sent and under repair, we accept and take it back, the customer accepts
  if (o.mode === "PARTNER_REPAIR") for (const x of slots) { if (x.key === "OB") x.as = "OB_P"; if (x.key === "IB") x.as = "IB_P"; if (x.key === "AC") x.as = "AC_P"; }
  // 朱总 2026-12-28 (a POTH in force, the chain said "出库 OBTH · 下一步"): the machines went to the partner for the quote and
  // that hand-over stands on the PRTH — it IS the sending. Once the POTH is there, the box is done by that record (the
  // PRTH and the day it went), and what the order waits for is the partner's 完成 and our acceptance.
  if (o.mode === "PARTNER_REPAIR") {
    const ob = slots.find((x) => x.key === "OB"), po = slots.find((x) => x.key === "PO");
    if (ob && !ob.docs.length && po?.done) {
      const h = (await prisma.purchaseInquiry.findMany({ where: { serviceOrderId: o.id, kind: "SUBCONTRACT", status: { not: "CANCELLED" } }, orderBy: { createdAt: "desc" }, select: { no: true, handover: true } })).find((q) => !!q.handover);
      if (h) {
        const was = ob.next, at = (h.handover as { at?: string } | null)?.at;
        ob.docs = [docTypeAllowed(me, "PR") ? { no: h.no, type: "PR", date: at ? localIso(new Date(at))?.slice(0, 10) : null } : { no: "·ho", type: "PR", hidden: true }];
        ob.done = true; ob.next = false; ob.skipped = false; ob.open = false;
        if (was) { const nx = slots.slice(slots.indexOf(ob) + 1).find((x) => !x.done && !x.optional); if (nx) { nx.next = true; nx.skipped = false; } }
      }
    }
  }
  const lastOf = (t: string) => [...o.documents].reverse().find((d) => d.type === t)?.no;
  for (const x of slots) if ((x.next || x.open) && !x.docs.length) {
    const pr = lastOf("PR"), po = lastOf("PO");
    const to = o.mode !== "PARTNER_REPAIR" && x.key === "PO" && pr ? `/purchasing/inquiries/${pr}` : o.mode !== "PARTNER_REPAIR" && x.key === "IB" && po ? `/purchasing/orders/${po}` : chainStepHref(o.no, x.key, intl, o.mode);
    if (pathAllows(me, to)) x.href = to;
  }
  // 带票交付 / 验收前开票 (2026-12-15): the invoice stands, the acceptance does not yet — the chain says so in words too
  // only while the order really stands before acceptance — a trade order accepted on its signed DN has no Acceptance row
  const billedEarly = beforeAcceptance(o.status) && slots.some((x) => (x.key === "IV" || x.key === "TI") && x.done);
  return { no: o.no, slots, intl, billedEarly };
}

