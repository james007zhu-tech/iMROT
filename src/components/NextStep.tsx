import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { MANGO_CODE } from "@/lib/agent";
import { sessionEmployeeCode } from "@/server/auth";

/**
 * 接下来 (朱总 2026-12-12: "填完了表单之后，没有被推着往前走的感觉"). Under the ✓ of a save: what 芒果 did on its own
 * because of it, where the work now stands and in whose hands, and this person's next thing — one tap away.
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
  const next = await prisma.duty.findFirst({ where: { employeeId: me.id, closedAt: null, lane: { not: "KNOW" }, ref: { notIn: [...orders] } }, orderBy: [{ score: "desc" }, { openedAt: "asc" }], select: { id: true, kind: true, ref: true, who: true } });
  if (!moved.length && !at.length && !next) return null;
  const stepName = (s: string) => (ft.has(`step.${s}`) ? ft(`step.${s}`) : s);
  const dutyText = (d: { kind: string; ref: string; who: string | null }) => d.kind.startsWith("step_") ? t("k_step", { ref: d.ref, who: d.who ?? "", step: stepName(d.kind.slice(5)) }) : t.has(`k_${d.kind}`) ? t(`k_${d.kind}`, { ref: d.ref, who: d.who ?? "" }) : `${d.kind} ${d.ref}`;
  return (
    <div data-next-step className="mt-1.5 space-y-1 border-t border-blue/25 pt-1.5 text-[13px] text-navy/80">
      {moved.map((m, i) => <p key={i} data-mango>🥭 {t.has(`mango_${m.action}`) ? t(`mango_${m.action}`, { ref: m.target ?? "" }) : `${t("mangoDid")} ${m.target ?? ""}`}</p>)}
      {at.map((r) => <p key={r.no} data-now-at>→ {t("nowAt", { ref: r.no, step: stepName(r.step), who: r.holderName || r.ownerName })}</p>)}
      {next && <p data-my-next><a href={`/go/${next.id}`} className="font-semibold text-blue underline-offset-2 hover:underline">{t("myNext")}：{dutyText(next)} →</a></p>}
    </div>
  );
}
