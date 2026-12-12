import { Flash } from "@/components/Flash";
import { Card, Field, PageHeader, Table, btnGhost, inputCls } from "@/components/ui";
import { RULES } from "@/lib/loop/rules";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function LoopRules({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const rows = await prisma.reminderRule.findMany().catch(() => []);
  const byId = new Map(rows.map((r) => [r.id, r]));

  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
      const reason = String(f.get("reason") ?? "").trim();
      if (!reason) throw new Error("LOOP_REASON_REQUIRED");
      const id = String(f.get("id") ?? "");
      const enabled = f.get("enabled") === "on";
      const seed = RULES.find((r) => r.id === id);
      if (!seed) throw new Error("NOT_FOUND");
      const before = await prisma.reminderRule.findUnique({ where: { id } });
      const next = await prisma.reminderRule.upsert({
        where: { id },
        create: { id, scenario: seed.scenario, trigger: seed.trigger, recipientRole: seed.recipientRole, templateKey: seed.templateKey, severity: seed.severity, enabled, changeNote: reason, updatedById: me.id },
        update: { enabled, changeNote: reason, updatedById: me.id, version: { increment: 1 } },
      });
      await prisma.reminderRuleVersion.create({ data: { ruleId: id, snapshot: { from: before?.enabled ?? null, to: next.enabled }, byId: me.id, changeNote: reason } });
      await audit(me.id, "LOOP_RULE", id, { enabled, reason });
      return "saved";
    }, "/admin/loop-rules");
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("rulesTitle")} back={{ href: "/admin", label: t("rulesTitle") }} />
      <Flash ok={ok} error={error} />
      <Card title={t("rulesTitle")}>
        <Table head={[t("colRule"), t("enabled"), t("reason"), ""]}>
          {RULES.map((r) => (
            <tr key={r.id}>
              <td className="font-mono text-xs">{r.id}<div className="text-navy/60">{r.phase} · {r.scenario}</div></td>
              <td colSpan={3}>
                <form action={save} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="id" value={r.id} />
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="enabled" defaultChecked={byId.get(r.id)?.enabled ?? true} /> {t("enabled")}</label>
                  <Field label={t("reason")} required><input name="reason" required className={inputCls} /></Field>
                  <button className={btnGhost}>{t("save")}</button>
                </form>
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </div>
  );
}
