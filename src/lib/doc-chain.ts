/**
 * 单据链 (朱总 2026-11-10: sales are L2C — "系统把单据链串起来"): the documents an order of each business mode
 * walks through, in order, and which of them exist. Pure; the order page draws it and tests pin the sequences.
 * "CPO" is the customer's own PO (a file, not a number of ours); "AC" is the acceptance record.
 */
import type { BusinessMode } from "@prisma/client";

export type ChainKey = "QT" | "ER" | "IN" | "CPO" | "PR" | "PO" | "IB" | "OB" | "RP" | "PM" | "PF" | "DN" | "AC" | "TI" | "IV" | "RC" | "ENQ" | "ADV" | "CUS";
export interface ChainStep { key: ChainKey; optional?: boolean }

const s = (key: ChainKey, optional = false): ChainStep => ({ key, optional });
const MONEY: ChainStep[] = [s("TI"), s("IV"), s("RC")];
/** 请款和税票分开 (朱总 2026-11-29): the service businesses bill on the IVTH first, the TITH follows, then the money */
const BILL_FIRST: ChainStep[] = [s("IV"), s("TI"), s("RC")];

export const CHAINS: Record<BusinessMode, ChainStep[]> = {
  // 自修 (朱总 2026-12-23 "所有的合作维修和自修的流程，也存在中间的断档 … 通过上面的流程步骤图给串起来"): parts that are short are
  // asked for (PRTH), ordered (POTH), received (IBTH) and issued (OBTH) before the repair — the four are there to be
  // walked, and OrderChain makes the one that is due the next step while a part is short.
  REPAIR: [s("QT"), s("ER", true), s("IN"), s("CPO"), s("PR", true), s("PO", true), s("IB", true), s("OB", true), s("RP"), s("DN", true), s("AC"), ...BILL_FIRST],
  // 合作维修: the partner inspects and quotes (its PRTH), so our own INTH is not a step the order waits for; after the
  // customer's PO: POTH → 外送 OBTH → 取回 IBTH → DNTH. PR / PO / OB / IB are all done on the order's partner page.
  PARTNER_REPAIR: [s("QT"), s("ER"), s("PR", true), s("IN", true), s("CPO"), s("PO"), s("OB"), s("IB"), s("DN"), s("AC"), ...BILL_FIRST],
  MAINTENANCE: [s("QT"), s("ER", true), s("IN", true), s("CPO"), s("OB", true), s("PM"), s("DN", true), s("AC"), ...BILL_FIRST],
  AUTOMATION_PROJECT: [s("QT"), s("CPO"), s("PR", true), s("PO", true), s("DN"), s("AC"), ...MONEY],
  DOMESTIC_TRADE: [s("QT"), s("CPO"), s("PR", true), s("PO", true), s("IB", true), s("OB"), s("DN"), ...MONEY],
  // 服务咨询 (2026-11-27): nothing is shipped — the customer's signed confirmation is the acceptance, then the money
  SERVICE_CONSULTING: [s("QT"), s("CPO"), s("AC"), ...BILL_FIRST],
  // 国际贸易 (朱总 2026-11-30): 客户询价 → 向供应商询价 PRTH → PFTH 报价 → 客户确认 PFI 或下 PO → 收预付款、开收据 → POTH →
  // 入库 → 出库 → 装箱单 DNTH (确认出运) → 海关回执 → 收尾款 RCTH. Zero-rated export: no TITH, no IVTH. Three steps are
  // not a paper type of their own: ENQ is the order itself (its QTTH number stays inside the company — the customer
  // gets the PFTH), ADV the receipt(s) of the advance, CUS the customs papers uploaded on the order.
  INTERNATIONAL_TRADE: [s("ENQ"), s("PR", true), s("PF"), s("CPO"), s("ADV"), s("PO", true), s("IB", true), s("OB"), s("DN"), s("CUS"), s("RC")],
};

export interface ChainDoc { no: string; type: string; date?: string | null; hidden?: boolean /** this reader may not see the number: the step shows as done, nothing more (v5 P2-7) */;
  /** the paper itself, one tap from the chain (朱总 2026-12-22): the signed and stamped version when it may be sealed, else the plain PDF with the reason in words */ pdf?: { href: string; sealed: boolean; why?: string } }
export interface ChainSlot extends ChainStep { docs: ChainDoc[]; done: boolean; next: boolean; /** the step under another name for this kind of order (合作维修: 送修 · 维修中, 我方验收 · 取回, 客户验收) — a key of the chain's own words */ as?: string;
  /** empty, and the order has gone past it (a later step is done): it is not what the order waits for */ skipped?: boolean;
  /** empty, not required, and it stands between what is done and what is next: it can be done now (the chain offers the way in) */ open?: boolean; /** where the step that is still empty is done — the "next" box is a way in, not only a word (朱总 2026-12-22) */ href?: string }

/** Papers whose PDF stands beside the number in the chain: by default the signed and stamped version (QT, PR, PO). */
export const CHAIN_SEALED = ["QT", "PR", "PO"];
/** The page on which an empty step of the chain is done. `intl`: an export's delivery note is written on the shipment page. */
export function chainStepHref(order: string, key: ChainKey, intl = false, mode?: BusinessMode): string {
  const at = (step: string) => `/service-orders/${order}/${step}`;
  // 合作维修: the partner's inquiry, the POTH, sending the machine out and taking it back are all on the partner page
  if (mode === "PARTNER_REPAIR" && (key === "PR" || key === "PO" || key === "OB" || key === "IB")) return at("partner");
  switch (key) {
    case "QT": case "ENQ": case "PF": return at("quote");
    case "ER": return at("receive");
    case "IN": return at("inspect");
    case "CPO": return at("confirm");
    case "PR": return `/purchasing/inquiries/new?order=${order}`;
    case "PO": return `/service-orders/${order}`; // which quote becomes the POTH is chosen from the order's own next step
    case "IB": return `/parts/movement?direction=IN&order=${order}`;
    case "OB": return `/parts/movement?direction=OUT&order=${order}`;
    case "RP": return at("repair");
    case "PM": return at("maintain");
    case "DN": return at(intl ? "ship" : "deliver");
    case "AC": return at("accept");
    case "TI": case "IV": return at("invoice");
    case "RC": case "ADV": return at("payment");
    case "CUS": return `/service-orders/${order}#export-docs`;
  }
}

/**
 * `extra` carries what is not a numbered document: the customer's PO (reference or file) and the acceptance record.
 * `next` marks the first required step that is still empty — where the chain stands.
 */
export function chainOf(mode: BusinessMode, docs: ChainDoc[], extra: { customerPo?: string | null; acceptance?: string | null; simple?: boolean;
  /** 国际贸易: whether the terms ask for an advance, which receipts are the advance, and whether part of it is still to come */ advance?: { asked: boolean; nos: string[]; open?: boolean };
  /** 国际贸易: the customs papers on the order ("3/3") once they are all there */ customs?: string | null;
  /** optional steps the order needs right now (a part is short: PRTH, then POTH, then IBTH) — they count as required */ need?: ChainKey[] } = {}): ChainSlot[] {
  const advNos = new Set(extra.advance?.nos ?? []);
  // 简易维修 (2026-11-29): the pick-up signature on the repair report stands for the DNTH and the acceptance sheet — the
  // DNTH leaves the chain unless one was written anyway
  const steps = (extra.simple ? CHAINS[mode].filter((st) => st.key !== "DN" || docs.some((d) => d.type === "DN")) : CHAINS[mode])
    .filter((st) => st.key !== "ADV" || extra.advance?.asked || advNos.size > 0); // terms without an advance: the step is not there
  const filled = steps.map((step) => {
    const mine = step.key === "CPO" ? (extra.customerPo ? [{ no: extra.customerPo, type: "CPO" }] : [])
      : step.key === "AC" ? (extra.acceptance ? [{ no: extra.acceptance, type: "AC" }] : [])
      : step.key === "CUS" ? (extra.customs ? [{ no: extra.customs, type: "CUS" }] : [])
      : step.key === "ENQ" ? docs.filter((d) => d.type === "QT")
      : step.key === "ADV" ? docs.filter((d) => d.type === "RC" && advNos.has(d.no))
      : step.key === "RC" ? docs.filter((d) => d.type === "RC" && !advNos.has(d.no))
      : docs.filter((d) => d.type === step.key);
    const done = mine.length > 0 && !(step.key === "ADV" && extra.advance?.open);
    return { ...step, docs: mine, done, next: false } as ChainSlot;
  });
  // Where the order stands (朱总 2026-12-23, an order that had its POTH, OBTH and IBTH still said "检测 INTH · 下一步"): after
  // the furthest step that is done. An empty step before it was passed over — it is not what the order waits for. The
  // money papers do not count for this: an invoice written before delivery (带票交付) leaves the delivery still to do.
  const MONEY_KEYS = new Set<ChainKey>(["TI", "IV", "RC", "ADV"]);
  let last = -1; filled.forEach((x, i) => { if (x.done && !MONEY_KEYS.has(x.key)) last = i; });
  const need = new Set(extra.need ?? []);
  const at = filled.findIndex((x, i) => !x.done && i > last && (!x.optional || need.has(x.key)));
  filled.forEach((x, i) => {
    if (x.done) return;
    if (i === at) x.next = true;
    else if (i < last) x.skipped = true;
    else if (x.optional && i > last && (at < 0 || i < at)) x.open = true;
  });
  return filled;
}
