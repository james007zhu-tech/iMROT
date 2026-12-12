import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { Card, Field, PageHeader, btnPrimary, inputCls } from "@/components/ui";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";

export const dynamic = "force-dynamic";

export default async function LoopCalendar({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
  const rows = await prisma.businessCalendar.findMany({ orderBy: { date: "asc" }, take: 80 }).catch(() => []);

  async function add(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (!hasRole(me, "MD")) throw new Error("NO_PERMISSION");
      const date = String(f.get("date") ?? "");
      const name = String(f.get("name") ?? "").trim();
      const reason = String(f.get("reason") ?? "").trim();
      if (!date || !name || !reason) throw new Error("LOOP_REASON_REQUIRED");
      const at = new Date(`${date}T00:00:00Z`);
      await prisma.businessCalendar.upsert({ where: { date: at }, create: { date: at, isWorkday: f.get("workday") === "on", name, source: "MANUAL" }, update: { isWorkday: f.get("workday") === "on", name, source: "MANUAL" } });
      await audit(me.id, "LOOP_CALENDAR", date, { name, reason });
      return "saved";
    }, "/admin/loop-calendar");
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("calendarTitle")} back={{ href: "/admin", label: t("calendarTitle") }} />
      <Flash ok={ok} error={error} />
      <p className="text-sm text-navy/70">{t("calendarHint")}</p>
      <Card title={t("calendarTitle")}>
        <ul className="space-y-1 text-sm">{rows.map((r) => <li key={r.date.toISOString()} className="font-mono">{r.date.toISOString().slice(0, 10)} {r.isWorkday ? t("workday") : t("restday")} {r.name}</li>)}{!rows.length && <li>{t("empty")}</li>}</ul>
        <form id="cal-add" action={add} className="space-y-3">
          <UploadRecognize kind="leave" formId="cal-add" title={t("calAdd")} hint={t("calendarHint")} />
          <Field label={t("calDate")} required><input name="date" type="date" required className={inputCls} /></Field>
          <Field label={t("calName")} required><input name="name" required className={inputCls} /></Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="workday" /> {t("workday")}</label>
          <Field label={t("reason")} required><input name="reason" required className={inputCls} /></Field>
          <button className={btnPrimary}>{t("calAdd")}</button>
        </form>
      </Card>
    </div>
  );
}
