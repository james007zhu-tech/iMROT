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
import { CHAIN_SEALED, chainOf, chainStepHref, type ChainKey, type ChainSlot } from "@/lib/doc-chain";
import { pathAllows } from "@/lib/caps";
import { sealState } from "@/server/seal";
import { holdWords } from "@/server/hold-words";
import { advanceOf, missingExportDocs, requiredExportDocs, type TradeTerms } from "@/lib/export";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, mayOpenOrder } from "@/server/scope";
import { orderChainSlots } from "@/server/order-chain";
import { DocChain } from "./DocChain";

/** The chain with the PDF button on QTTH / PRTH / POTH — the sealed version when the paper may be sealed. */
export async function orderChainData(no: string): Promise<{ no: string; slots: ChainSlot[]; intl: boolean; billedEarly: boolean } | null> {
  const [d, u] = await Promise.all([orderChainSlots(no), getTranslations("ui")]);
  if (!d) return null;
  const slots = d.slots;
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
  return d;
}

export async function OrderChain({ no, here }: { no: string; here?: string[] }) {
  const [d, u] = await Promise.all([orderChainData(no), getTranslations("ui")]);
  if (!d) return null;
  const { slots, intl, billedEarly } = d;
  return billedEarly ? <div className="space-y-1"><DocChain order={d.no} slots={slots} here={here} intl={intl} /><p className="inline-block rounded-md border border-[#E6A23C] bg-[#FFF4E5] px-2 py-0.5 text-xs font-semibold text-[#7A4A00]">{u("billedNotAccepted")}</p></div> : <DocChain order={d.no} slots={slots} here={here} intl={intl} />;
}

/** Which step of the chain a page under /service-orders/<no>/… (or a form opened from the machine) is about. */
export function chainStepOf(path: string | null | undefined): string[] | undefined {
  const seg = (path ?? "").split("?")[0].split("/").filter(Boolean);
  const step = seg[0] === "service-orders" ? seg[2] : seg[0];
  // an export order's quote page is its PFTH, its shipment page the packing list (the chain has no QT step there)
  const map: Record<string, string[]> = { quote: ["QT", "PF"], receive: ["ER"], receiving: ["ER"], inspect: ["IN"], inspections: ["IN"], confirm: ["CPO"], repair: ["RP"], maintain: ["PM"], deliver: ["DN"], accept: ["AC"], invoice: ["IV", "TI"], payment: ["RC", "ADV"], ship: ["DN"] };
  return step ? map[step] : undefined;
}
