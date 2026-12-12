import { Alert, Card, PageHeader, Table } from "@/components/ui";
import { businessClosureOn } from "@/lib/closure";
import { readConfig } from "@/lib/loop/config";
import { loopEngineMode } from "@/lib/loop/mode";
import { perUserPerDay } from "@/lib/loop/metrics";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function Shadow() {
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const mode = loopEngineMode();
  const rows = await prisma.reminderEvent.findMany({ where: { status: "SHADOW" }, take: 2000, select: { ruleId: true, recipientId: true, dueAt: true, status: true } }).catch(() => []);
  const byRule = new Map<string, number>();
  for (const r of rows) byRule.set(r.ruleId, (byRule.get(r.ruleId) ?? 0) + 1);
  const per = perUserPerDay(rows.map((r) => ({ recipientId: r.recipientId ?? "?", dueAt: r.dueAt.toISOString(), status: r.status })));
  const cap = readConfig().shadowMax;
  const hot = Object.entries(per).filter(([, n]) => n > cap);

  return (
    <div className="space-y-4">
      <PageHeader title={t("shadowTitle")} back={{ href: "/admin", label: t("shadowTitle") }} />
      <p className="text-sm text-navy/70">{t("modeNow", { mode })}</p>
      {!businessClosureOn() && <Alert>{t("closureOff")}</Alert>}
      {!!hot.length && <Alert>{t("overCap", { n: String(hot.length), cap: String(cap) })}</Alert>}
      <Card title={t("perRule")}>
        <Table head={[t("colRule"), t("count")]}>
          {[...byRule.entries()].sort((a, b) => b[1] - a[1]).map(([id, n]) => <tr key={id}><td className="font-mono">{id}</td><td>{n}</td></tr>)}
        </Table>
        {!rows.length && <p className="text-sm text-navy/70">{t("empty")}</p>}
      </Card>
    </div>
  );
}
