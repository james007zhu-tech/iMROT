import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { Card, Field, PageHeader, btnPrimary, inputCls } from "@/components/ui";
import { channelText, decisionQuestions, type DigestModel } from "@/lib/loop/digest";
import { decideBlock, decisionErrors } from "@/lib/loop/machines";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { prisma } from "@/lib/db";
import { audit } from "@/server/audit";
import { currentEmployee } from "@/server/auth";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";

export const dynamic = "force-dynamic";

export default async function Digest({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const t = await getTranslations("loop");
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) notFound();
  const open = await prisma.decisionRequest.findMany({ where: { status: "OPEN" }, orderBy: { createdAt: "asc" }, take: 40 }).catch(() => []);
  const model: DigestModel = {
    date: "", decisions: decisionQuestions(open.map((d) => ({ id: d.id, requesterId: d.requesterId, status: "OPEN" as const, question: d.question, recommendedOption: d.recommendedOption }))),
    exceptions: 0, overdue30: 0, overdue60: 0, reworkOpen: 0, closedYesterday: 0, review: false,
  };
  const text = channelText(model);

  async function decide(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      if (decideBlock(hasRole(me, "MD"))) throw new Error("DECISION_MD_ONLY");
      const id = String(f.get("id") ?? "");
      const option = String(f.get("option") ?? "");
      const row = await prisma.decisionRequest.findUnique({ where: { id } });
      if (!row || row.status !== "OPEN") throw new Error("NOT_FOUND");
      const options = row.options as { key: string }[];
      if (!options.some((o) => o.key === option)) throw new Error("DECISION_RECOMMENDATION_REQUIRED");
      await prisma.decisionRequest.update({ where: { id }, data: { status: "DECIDED", decidedOption: option, decidedAt: new Date(), decidedById: me.id, decisionNote: String(f.get("note") ?? "") || null } });
      if (option === "B") {
        const customerId = String(f.get("customerId") ?? "");
        if (customerId) await prisma.customer.update({ where: { id: customerId }, data: { creditHold: true, creditHoldDecisionId: id } }).catch(() => undefined);
      }
      await audit(me.id, "LOOP_DECIDE", id, { option });
      return "saved";
    }, "/loops/digest");
  }

  async function ask(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const question = String(f.get("question") ?? "").trim();
      const options = [1, 2, 3, 4].map((n) => ({ key: String.fromCharCode(64 + n), label: String(f.get(`o${n}`) ?? "").trim() })).filter((o) => o.label);
      const recommended = String(f.get("recommended") ?? "");
      const nextChaseAt = String(f.get("nextChaseAt") ?? "");
      const problems = decisionErrors({ options, recommendedOption: recommended, nextChaseAt });
      if (!question || problems.length) throw new Error(problems[0] ?? "DECISION_OPTIONS_MIN2");
      const row = await prisma.decisionRequest.create({ data: { requesterId: me.id, question, options, recommendedOption: recommended, nextChaseAt: new Date(`${nextChaseAt}T01:30:00Z`), urgency: "NORMAL" } });
      await audit(me.id, "LOOP_DECISION_ASK", row.id, { question });
      return "saved";
    }, "/loops/digest");
  }

  return (
    <div className="space-y-4">
      <PageHeader title={t("digestTitle")} back={{ href: "/loops", label: t("inboxTitle") }} />
      <Flash ok={ok} error={error} />
      <Card title={t("digestDecisions")}>
        <pre className="whitespace-pre-wrap text-sm">{text}</pre>
        {open.map((d) => (
          <form key={d.id} action={decide} className="space-y-2 border-t pt-3">
            <input type="hidden" name="id" value={d.id} />
            <p className="text-sm">{d.question}</p>
            <Field label={t("colStage")}><input name="option" required className={inputCls} placeholder="A" /></Field>
            <Field label={t("reason")}><input name="note" className={inputCls} /></Field>
            <button className={btnPrimary}>{t("save")}</button>
          </form>
        ))}
      </Card>
      <Card title={t("askTitle")}>
        <form id="ask-decision" action={ask} className="space-y-3">
          <UploadRecognize kind="expense" formId="ask-decision" title={t("askTitle")} hint={t("askHint")} />
          <Field label={t("question")} required><input name="question" required className={inputCls} /></Field>
          <Field label="A" required><input name="o1" required className={inputCls} /></Field>
          <Field label="B" required><input name="o2" required className={inputCls} /></Field>
          <Field label={t("recommended")} required><input name="recommended" required className={inputCls} placeholder="A" /></Field>
          <Field label={t("newDue")} required><input name="nextChaseAt" type="date" required className={inputCls} /></Field>
          <button className={btnPrimary}>{t("save")}</button>
        </form>
      </Card>
    </div>
  );
}
