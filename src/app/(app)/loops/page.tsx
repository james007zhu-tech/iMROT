import { Flash } from "@/components/Flash";
import { Alert, Card, Field, PageHeader, Table, btnGhost, inputCls } from "@/components/ui";
import { loopEngineMode } from "@/lib/loop/mode";
import { snoozeBlock } from "@/lib/loop/machines";
import { businessClosureOn } from "@/lib/closure";
import { guarded } from "@/lib/action-result";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default async function Loops({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  const mode = loopEngineMode();
  const rows = mode === "off" ? [] : await prisma.reminderEvent.findMany({
    where: mode === "on" ? { recipientId: me.id, status: { in: ["PENDING", "SENT", "ACKED", "SNOOZED"] } } : { id: "__none__" },
    orderBy: { dueAt: "asc" },
    take: 80,
  }).catch(() => []);

  async function act(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const id = String(f.get("id") ?? "");
      const kind = String(f.get("kind") ?? "");
      const row = await prisma.reminderEvent.findFirst({ where: { id, recipientId: me.id } });
      if (!row) throw new Error("NOT_FOUND");
      if (kind === "move") {
        const reason = String(f.get("reason") ?? "");
        const due = String(f.get("due") ?? "");
        const problem = snoozeBlock(reason, due);
        if (problem) throw new Error(problem);
        await prisma.reminderEvent.update({ where: { id }, data: { status: "SNOOZED", feedback: "SNOOZE", feedbackNote: reason, dueAt: new Date(`${due}T01:30:00Z`) } });
      } else {
        await prisma.reminderEvent.update({ where: { id }, data: { status: "RESOLVED", resolution: kind === "na" ? "USER_NOT_APPLICABLE" : "USER_DONE", feedback: kind === "na" ? "NOT_APPLICABLE" : "USER_DONE", resolvedAt: new Date(), ackedAt: new Date() } });
      }
      await audit(me.id, "LOOP_REMINDER", id, { kind });
      return "saved";
    }, "/loops");
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("inboxTitle")} back={{ href: "/home", label: t("inboxTitle") }} actions={hasRole(me, "MD") ? <Link href="/loops/digest" className={btnGhost}>{t("digestTitle")}</Link> : undefined} />
      <Flash ok={ok} error={error} />
      {mode === "shadow" && <Alert>{t("shadowBanner")}</Alert>}
      {mode === "off" && <Alert>{t("offBanner")}</Alert>}
      {mode !== "off" && !businessClosureOn() && <Alert>{t("closureOff")}</Alert>}
      <Card title={t("inboxTitle")}>
        {!rows.length && <p className="text-sm text-navy/70">{t("empty")}</p>}
        {!!rows.length && (
          <Table head={[t("colRule"), t("colWhen"), t("colStage"), ""]}>
            {rows.map((r) => {
              const p = (r.payload ?? {}) as Record<string, string>;
              const say = t as unknown as (key: string, values?: Record<string, string>) => string;
              const line = t.has(r.templateKey) ? say(r.templateKey, p) : r.ruleId;
              return (
                <tr key={r.id}>
                  <td className="font-mono">{r.ruleId}<div className="text-navy/70">{line}</div><div className="text-navy/70">{r.ref}</div></td>
                  <td>{r.dueAt.toISOString().slice(0, 16).replace("T", " ")}</td>
                  <td>{p.customer || p.inv || p.no || p.missing || ""}</td>
                  <td>
                    <form action={act} id={`loop-${r.id}`} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="id" value={r.id} />
                      <button name="kind" value="done" className={btnGhost}>{t("actDone")}</button>
                      <button name="kind" value="na" className={btnGhost}>{t("actNa")}</button>
                      <Field label={t("newDue")}><input name="due" type="date" className={inputCls} /></Field>
                      <Field label={t("reason")}><input name="reason" className={inputCls} /></Field>
                      <button name="kind" value="move" className={btnGhost}>{t("actMove")}</button>
                    </form>
                  </td>
                </tr>
              );
            })}
          </Table>
        )}
      </Card>
    </div>
  );
}
