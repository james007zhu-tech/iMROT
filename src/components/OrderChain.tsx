/**
 * 单据链在所有页面都看得到 (朱总 2026-11-29: "单据链是个很好的东西，要起到整个单据链的作用"): the strip of an order's
 * documents — which exist, which is next — under the title of every page that stands on an order: the order's overview,
 * every step form, every document's own page. The engineer sees whether the quote went out and the customer agreed,
 * finance sees what came before the invoice. Numbers and dates only: no amount is ever in the chain, and a document the
 * person's role may not open (税票、请款、收据 for the shop floor) shows as done without its number (派修单 v5 P2-7).
 */
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { localIso } from "@/lib/dates";
import { chainOf } from "@/lib/doc-chain";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, mayOpenOrder } from "@/server/scope";
import { DocChain } from "./DocChain";

export async function OrderChain({ no, here }: { no: string; here?: string[] }) {
  const [o, me, u] = await Promise.all([
    prisma.serviceOrder.findUnique({ where: { no }, select: { id: true, no: true, mode: true, simpleFlow: true, quoteConfirmedAt: true, customerRef: true, attachments: true, acceptance: { select: { acceptedAt: true } }, documents: { where: { voidedAt: null }, orderBy: { issuedAt: "asc" }, select: { no: true, type: true, issuedAt: true } } } }),
    currentEmployee(), getTranslations("ui"),
  ]);
  if (!o || !(await mayOpenOrder(me, o.id))) return null; // an order outside the person's range shows nothing of itself
  const poFile = ((o.attachments as { name: string; kind: string }[] | null) ?? []).find((a) => a.kind === "PO")?.name;
  const slots = chainOf(o.mode, o.documents.map((d, i) => (docTypeAllowed(me, d.type) ? { no: d.no, type: d.type, date: localIso(d.issuedAt)?.slice(0, 10) } : { no: `·${i}`, type: d.type, hidden: true, date: ["TI", "IV", "RC", "CN"].includes(d.type) ? undefined : localIso(d.issuedAt)?.slice(0, 10) })), {
    customerPo: o.quoteConfirmedAt ? (o.simpleFlow ? u("poAgreed") : o.customerRef || poFile || u("poConfirmed")) : null,
    acceptance: o.acceptance ? (localIso(o.acceptance.acceptedAt)?.slice(0, 10) ?? u("step_accept")) : null,
    simple: o.simpleFlow,
  });
  return <DocChain order={o.no} slots={slots} here={here} />;
}

/** Which step of the chain a page under /service-orders/<no>/… (or a form opened from the machine) is about. */
export function chainStepOf(path: string | null | undefined): string[] | undefined {
  const seg = (path ?? "").split("?")[0].split("/").filter(Boolean);
  const step = seg[0] === "service-orders" ? seg[2] : seg[0];
  const map: Record<string, string[]> = { quote: ["QT"], receive: ["ER"], receiving: ["ER"], inspect: ["IN"], inspections: ["IN"], confirm: ["CPO"], repair: ["RP"], maintain: ["PM"], deliver: ["DN"], accept: ["AC"], invoice: ["IV", "TI"], payment: ["RC"], ship: ["PF"] };
  return step ? map[step] : undefined;
}
