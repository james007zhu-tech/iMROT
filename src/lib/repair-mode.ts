/**
 * 维修还是合作维修 (朱总 2026-12-16 13:54: "现在有好几个订单都出现问题，其实是合作维修，但是默认成了维修 … 重点是如何能让大家
 * 第一时间准确的选择它是维修还是合作维修 … 第二呢是在选错了的情况下，在轮到我批复的时候，它可以进行修改").
 * Who repairs the machine is suggested from what the order already knows, with the reasons spelled out — the people (and the
 * AI) choosing see why, and an order whose mode disagrees with the suggestion says so on its page.
 */
export type RepairMode = "REPAIR" | "PARTNER_REPAIR";
export type Why = { k: string; p?: Record<string, string | number> };
export type Hint = { suggest: RepairMode | null; strong: boolean; why: Why[]; partners: string[] };

/** Trades our own workshop does: drives, controllers, panels, sensors. */
const OURS = new Set(["VFD", "PLC", "PANEL", "SENSOR"]);
/** What goes to a partner: a motor (rewinding, bearings). A DRIVE_TRAIN file is the whole 传动链 — drive and motor — so it says nothing. */
const PARTNERS = new Set(["MOTOR"]);
/** The fault or the request says it in so many words: sent out (外委). */
const SENT_OUT = /外委|委外|外发|送外|外协|合作厂|subcontract|outsourc/i;
/** Mechanical work — a partner's trade. */
const WORDS = /重绕|绕组|线圈|定子|转子|轴承|鼓风机|风机|罗茨|水泵|泵|齿轮|减速机|机械|加工|焊|rewind|winding|stator|rotor|bearing|blower|fan |pump|gear|machin|weld/i;

export function suggestRepairMode(input: {
  types: string[];
  symptom?: string | null;
  /** past orders of the same model (or series): how many went each way */
  history?: { repair: number; partner: number };
  /** partners whose trades cover these machines */
  partners?: string[];
  /** open repair jobs per in-house engineer, on average */
  load?: number | null;
  /** the MD's table, machine type → SELF | PARTNER (流程简化 §2.3): when given it replaces the built-in lists below — one table for the ERTH and for this hint */
  table?: Record<string, "SELF" | "PARTNER">;
}): Hint {
  const why: Why[] = [];
  const types = [...new Set(input.types)];
  let partner = 0, ours = 0;
  for (const t of types) {
    const toPartner = input.table ? input.table[t] === "PARTNER" : PARTNERS.has(t);
    const toUs = input.table ? input.table[t] === "SELF" && t !== "DRIVE_TRAIN" && t !== "OTHER" : OURS.has(t);
    if (toPartner) { partner += 3; why.push(t === "MOTOR" ? { k: "rmType_MOTOR" } : { k: "rmTypeTable", p: { type: t } }); }
    else if (toUs) { ours += 2; why.push({ k: "rmTypeOurs", p: { type: t } }); }
  }
  const out = input.symptom?.match(SENT_OUT)?.[0];
  if (out) { partner += 3; why.push({ k: "rmWords", p: { word: out.trim() } }); }
  const word = input.symptom?.match(WORDS)?.[0];
  if (word) { partner += 2; why.push({ k: "rmWords", p: { word: word.trim() } }); }
  const h = input.history;
  if (h && h.repair + h.partner > 0) {
    if (h.partner > h.repair) { partner += 2; why.push({ k: "rmHistoryPartner", p: { partner: h.partner, repair: h.repair } }); }
    else if (h.repair > h.partner) { ours += 2; why.push({ k: "rmHistoryOurs", p: { partner: h.partner, repair: h.repair } }); }
  }
  if (input.load != null && input.load >= 5) { partner += 1; why.push({ k: "rmLoad", p: { n: Math.round(input.load * 10) / 10 } }); }
  const suggest: RepairMode | null = partner > ours ? "PARTNER_REPAIR" : ours > partner ? "REPAIR" : null;
  return { suggest, strong: Math.abs(partner - ours) >= 3, why, partners: input.partners ?? [] };
}

/** Until the order is invoiced the mode can still change; once the quote is out only the MD changes it. */
export function modeChangeBlocker(o: { mode: string; status: string; billed: boolean; atPartner?: boolean; partnerPo?: boolean }, to: RepairMode): string | null {
  if (o.mode !== "REPAIR" && o.mode !== "PARTNER_REPAIR") return "MODE_NOT_REPAIR";
  if (o.mode === to) return "MODE_SAME";
  if (["CANCELLED", "CLOSED", "DECLINED"].includes(o.status)) return "MODE_ORDER_CLOSED";
  if (o.billed) return "MODE_AFTER_INVOICE";
  if (to === "REPAIR" && o.atPartner) return "MODE_AT_PARTNER";
  if (to === "REPAIR" && o.partnerPo) return "MODE_PARTNER_PO";
  return null;
}

/** The evidence in plain English, for the AI tools (the pages use the ui.rm* texts). */
export function whyInEnglish(h: Hint): string {
  const say: Record<string, (p: Record<string, string | number>) => string> = {
    rmType_MOTOR: () => "a motor — rewinding or bearings, partner work",
    rmTypeOurs: (p) => `${p.type} — our own trade`,
    rmWords: (p) => `the fault mentions "${p.word}"`,
    rmHistoryPartner: (p) => `the same model went to a partner ${p.partner} times, to our bench ${p.repair} times`,
    rmHistoryOurs: (p) => `the same model went to our bench ${p.repair} times, to a partner ${p.partner} times`,
    rmLoad: (p) => `our engineers carry ${p.n} open repairs each on average`,
  };
  return h.why.map((w) => say[w.k]?.(w.p ?? {}) ?? w.k).join("; ");
}
