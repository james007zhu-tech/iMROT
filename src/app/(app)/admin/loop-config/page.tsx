import { Flash } from "@/components/Flash";
import { Card, Field, PageHeader, Table, btnGhost, inputCls } from "@/components/ui";
import { CONFIG_ITEMS } from "@/lib/loop/config";
import { loopEngineMode } from "@/lib/loop/mode";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function LoopConfig({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const saved = await prisma.reminderConfig.findMany().catch(() => []);
  const have = new Map(saved.map((r) => [r.key, r.valueJson]));

  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
      const reason = String(f.get("reason") ?? "").trim();
      if (!reason) throw new Error("LOOP_REASON_REQUIRED");
      const key = String(f.get("key") ?? "");
      const item = CONFIG_ITEMS.find((i) => i.key === key);
      if (!item) throw new Error("NOT_FOUND");
      const raw = String(f.get("value") ?? "");
      const value = item.type === "number" ? Number(raw) : item.type === "bool" ? raw === "true" : raw;
      await prisma.reminderConfig.upsert({
        where: { key },
        create: { key, valueJson: value, valueType: item.type, editableBy: item.editableBy, unit: item.unit, description: reason, updatedById: me.id },
        update: { valueJson: value, version: { increment: 1 }, description: reason, updatedById: me.id },
      });
      await audit(me.id, "LOOP_CONFIG", key, { value, reason });
      return "saved";
    }, "/admin/loop-config");
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("configTitle")} back={{ href: "/admin", label: t("configTitle") }} />
      <Flash ok={ok} error={error} />
      <p className="text-sm text-navy/70">{t("modeNow", { mode: loopEngineMode() })}</p>
      <Card title={t("configTitle")}>
        <Table head={[t("colRule"), t("threshold"), t("reason"), ""]}>
          {CONFIG_ITEMS.map((i) => (
            <tr key={i.key}>
              <td className="font-mono text-xs">{i.key}<div className="text-navy/60">{i.editableBy} · {t(`unit_${i.unit}`)}</div></td>
              <td colSpan={3}>
                <form action={save} className="flex flex-wrap items-end gap-2">
                  <input type="hidden" name="key" value={i.key} />
                  <Field label={t("threshold")}><input name="value" defaultValue={String(have.get(i.key) ?? i.value)} className={inputCls} /></Field>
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
