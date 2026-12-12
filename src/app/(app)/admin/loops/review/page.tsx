import { Card, PageHeader, Table } from "@/components/ui";
import { loopStats } from "@/lib/loop/metrics";
import { bkkDate } from "@/lib/loop/calendar";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function Review({ searchParams }: { searchParams: Promise<{ month?: string }> }) {
  const { month } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const today = bkkDate(new Date());
  const ym = month && /^\d{4}-\d{2}$/.test(month) ? month : today.slice(0, 7);
  const events = await prisma.reminderEvent.findMany({ take: 2000, select: { ruleId: true, status: true, escalationLevel: true, resolution: true } }).catch(() => []);
  const loops = await prisma.loop.findMany({ take: 2000, select: { type: true, openedAt: true, closedAt: true, nextActionDueAt: true, ownerId: true, status: true } }).catch(() => []);
  const stats = loopStats(
    events.map((e) => ({ ruleId: e.ruleId, status: e.status, level: e.escalationLevel, resolution: e.resolution })),
    loops.map((l) => ({ type: l.type, openedAt: l.openedAt.toISOString(), closedAt: l.closedAt?.toISOString() ?? null, nextActionDueAt: l.nextActionDueAt?.toISOString().slice(0, 10) ?? null, ownerId: l.ownerId, status: l.status })),
    today,
  );
  const byRule = new Map<string, number>();
  for (const e of events) byRule.set(e.ruleId, (byRule.get(e.ruleId) ?? 0) + 1);

  return (
    <div className="space-y-4">
      <PageHeader title={`${t("reviewTitle")} ${ym}`} back={{ href: "/admin", label: t("reviewTitle") }} />
      <p className="text-sm text-navy/70">{t("reviewHint")}</p>
      <Card title={t("reviewTitle")}>
        <Table head={[t("colRule"), t("count")]}>
          <tr><td>{t("hitRate")}</td><td>{stats.hitRate}</td></tr>
          <tr><td>{t("falseRate")}</td><td>{stats.falseRate}</td></tr>
          <tr><td>{t("escalationRate")}</td><td>{stats.escalationRate}</td></tr>
          <tr><td>{t("overdue")}</td><td>{stats.overdue}</td></tr>
          <tr><td>{t("broken")}</td><td>{stats.broken}</td></tr>
          {[...byRule.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => <tr key={id}><td className="font-mono">{id}</td><td>{n}</td></tr>)}
        </Table>
      </Card>
    </div>
  );
}
