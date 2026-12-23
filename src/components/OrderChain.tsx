/**
 * 单据链在所有页面都看得到 (朱总 2026-11-29: "单据链是个很好的东西，要起到整个单据链的作用"): the strip of an order's
 * documents — which exist, which is next — under the title of every page that stands on an order: the order's overview,
 * every step form, every document's own page. The engineer sees whether the quote went out and the customer agreed,
 * finance sees what came before the invoice. Numbers and dates only: no amount is ever in the chain, and a document the
 * person's role may not open (税票、请款、收据 for the shop floor) shows as done without its number (派修单 v5 P2-7).
 */
import { beforeAcceptance } from "@/lib/early-invoice";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { localIso } from "@/lib/dates";
import { CHAIN_SEALED, chainOf, chainStepHref, type ChainKey } from "@/lib/doc-chain";
import { pathAllows } from "@/lib/caps";
import { sealState } from "@/server/seal";
import { holdWords } from "@/server/hold-words";
import { advanceOf, missingExportDocs, requiredExportDocs, type TradeTerms } from "@/lib/export";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, mayOpenOrder } from "@/server/scope";
import { DocChain } from "./DocChain";

export async function OrderChain({ no, here }: { no: string; here?: string[] }) {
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
      const { checkNeedsStock } = await import("@/server/slm-docs");
      const short = (await checkNeedsStock(rows)).some((n) => Number((n as { short?: number }).short ?? 0) > 0);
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
  const lastOf = (t: string) => [...o.documents].reverse().find((d) => d.type === t)?.no;
  for (const x of slots) if ((x.next || x.open) && !x.docs.length) {
    const pr = lastOf("PR"), po = lastOf("PO");
    const to = o.mode !== "PARTNER_REPAIR" && x.key === "PO" && pr ? `/purchasing/inquiries/${pr}` : o.mode !== "PARTNER_REPAIR" && x.key === "IB" && po ? `/purchasing/orders/${po}` : chainStepHref(o.no, x.key, intl, o.mode);
    if (pathAllows(me, to)) x.href = to;
  }
  // 朱总 2026-12-22 "TITH 和 IVTH 的框里那两个 pdf 的小标识很好，QTTH、PRTH、POTH 也需要，且默认应该是签字盖章版本": the same
  // button on the quotation, the inquiry and the purchase order. It opens the sealed version whenever the paper may be
  // sealed (src/server/seal.ts decides, the same for whoever asks); when it may not, the plain PDF, marked as unsigned
  // with the reason in words — never a button that only refuses.
  for (const x of slots) if (x.key !== "ENQ") for (const d of x.docs) {
    if (d.hidden || !CHAIN_SEALED.includes(d.type) || !/^(TEST-)?[A-Z]{2}(TH|VN|CN)\d/.test(d.no)) continue;
    const st = await sealState(d.no);
    d.pdf = st.ok ? { href: `/api/documents/${d.no}/sealed`, sealed: true }
      : { href: `/api/documents/${d.no}/render?format=pdf`, sealed: false, why: st.reason === "SEAL_NOT_THIS_PAPER" || st.reason === "SEAL_VOID" || !u.has(`sealWhy_${st.reason}`) ? undefined : u(`sealWhy_${st.reason}`, { who: st.reason === "SEAL_WAITS_TERMS" ? (await holdWords((st.who ?? "").split(" "))).join("；") : st.who ?? "" }) };
  }
  // 带票交付 / 验收前开票 (2026-12-15): the invoice stands, the acceptance does not yet — the chain says so in words too
  // only while the order really stands before acceptance — a trade order accepted on its signed DN has no Acceptance row
  const billedEarly = beforeAcceptance(o.status) && slots.some((x) => (x.key === "IV" || x.key === "TI") && x.done);
  return billedEarly ? <div className="space-y-1"><DocChain order={o.no} slots={slots} here={here} intl={intl} /><p className="inline-block rounded-md border border-[#E6A23C] bg-[#FFF4E5] px-2 py-0.5 text-xs font-semibold text-[#7A4A00]">{u("billedNotAccepted")}</p></div> : <DocChain order={o.no} slots={slots} here={here} intl={intl} />;
}

/** Which step of the chain a page under /service-orders/<no>/… (or a form opened from the machine) is about. */
export function chainStepOf(path: string | null | undefined): string[] | undefined {
  const seg = (path ?? "").split("?")[0].split("/").filter(Boolean);
  const step = seg[0] === "service-orders" ? seg[2] : seg[0];
  // an export order's quote page is its PFTH, its shipment page the packing list (the chain has no QT step there)
  const map: Record<string, string[]> = { quote: ["QT", "PF"], receive: ["ER"], receiving: ["ER"], inspect: ["IN"], inspections: ["IN"], confirm: ["CPO"], repair: ["RP"], maintain: ["PM"], deliver: ["DN"], accept: ["AC"], invoice: ["IV", "TI"], payment: ["RC", "ADV"], ship: ["DN"] };
  return step ? map[step] : undefined;
}
