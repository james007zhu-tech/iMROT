import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { MANGO_CODE } from "@/lib/agent";
import { sessionEmployeeCode } from "@/server/auth";
// the light half of the chain (no papers, no seal, no file store) — this component is on every page that shows a ✓ (rule 100)
import { orderChainSlots } from "@/server/order-chain";

/**
 * 接下来 (朱总 2026-12-12: "填完了表单之后，没有被推着往前走的感觉"). Under the ✓ of a save: what 芒果 did on its own
 * because of it, and where the work now stands and in whose hands.
 * Read from the audit log, the flow of open orders and the person's ledger; nothing here is asked of the model.
 */
export async function NextStep() {
  const code = await sessionEmployeeCode().catch(() => null);
  if (!code) return null;
  const me = await prisma.employee.findUnique({ where: { code }, select: { id: true } });
  if (!me) return null;
  const since = new Date(Date.now() - 90_000);
  const [t, ft, mine, mango] = await Promise.all([
    getTranslations("msg"), getTranslations("flow"),
    prisma.auditLog.findMany({ where: { actorId: me.id, at: { gte: since } }, orderBy: { at: "desc" }, take: 6, select: { target: true } }),
    prisma.employee.findUnique({ where: { code: MANGO_CODE }, select: { id: true } }),
  ]);
  const moved = mango ? await prisma.auditLog.findMany({ where: { actorId: mango.id, at: { gte: since } }, orderBy: { at: "desc" }, take: 3, select: { action: true, target: true } }) : [];
  // the orders this save touched: the record itself, or the order its paper belongs to
  const targets = [...new Set(mine.map((a) => a.target).filter(Boolean) as string[])];
  const docs = targets.length ? await prisma.document.findMany({ where: { no: { in: targets } }, select: { serviceOrder: { select: { no: true } } } }) : [];
  const orders = new Set([...targets, ...docs.map((d) => d.serviceOrder?.no).filter(Boolean) as string[]]);
  const { openSteps } = await import("@/server/flow");
  const at = orders.size ? (await openSteps(new Date())).filter((r) => orders.has(r.no)).slice(0, 2) : [];
  // 朱总 2026-12-19: nothing about other orders here ("不要出现在与这个 QTTH 无关的订单里，形成 distraction") — the person's
  // other work stays in the bell and the to-do list
  // 朱总 2026-12-23 "应该是推进到可能的下一步；而且要根据实际情况来生成下一步的可能性的列表": the order this save was about —
  // its next step first, then every step that can be done now — as buttons. The same answer as the chain (orderChainData).
  let opts: { key: string; href: string; next: boolean }[] = [], optsOf = "", optsIntl = false;
  for (const no of orders) {
    if (!/^(TEST-)?QT[A-Z]{2}\d/.test(no)) continue;
    const d = await orderChainSlots(no).catch((e) => { console.error("[next-options]", (e as Error).message); return null; });
    if (!d) continue;
    opts = d.slots.filter((x) => x.href && (x.next || x.open)).map((x) => ({ key: x.key, href: x.href!, next: x.next })).sort((a, b) => Number(b.next) - Number(a.next));
    optsOf = d.no; optsIntl = d.intl; break;
  }
  if (!moved.length && !at.length && !opts.length) return null;
  const ct = await getTranslations("chain");
  const stepName = (s: string) => (ft.has(`step.${s}`) ? ft(`step.${s}`) : s);
  return (
    <div data-next-step className="mt-1.5 space-y-1 border-t border-blue/25 pt-1.5 text-[13px] text-navy/80">
      {moved.map((m, i) => <p key={i} data-mango>🥭 {t.has(`mango_${m.action}`) ? t(`mango_${m.action}`, { ref: m.target ?? "" }) : `${t("mangoDid")} ${m.target ?? ""}`}</p>)}
      {at.map((r) => <p key={r.no} data-now-at>→ {t("nowAt", { ref: r.no, step: stepName(r.step), who: r.holderName || r.ownerName })}</p>)}
      {opts.length > 0 && <div data-next-options={optsOf} className="flex flex-wrap items-center gap-1.5 pt-0.5"><span className="font-semibold text-navy">{ct("nextCan")}</span>{opts.map((x) => <a key={x.key} href={x.href} className={x.next ? "inline-flex min-h-8 items-center rounded-md bg-navy px-3 text-[13px] font-semibold text-white hover:bg-navy/90" : "inline-flex min-h-8 items-center rounded-md border border-navy/40 bg-white px-3 text-[13px] font-semibold text-navy hover:bg-tint"}>{ct(optsIntl && ["DN", "RC", "CPO"].includes(x.key) ? `${x.key}_X` : x.key)} →</a>)}</div>}
    </div>
  );
}
