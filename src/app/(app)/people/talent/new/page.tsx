import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { can } from "@/lib/caps";
import { guarded } from "@/lib/action-result";
import { readCandidateForm } from "@/lib/talent-form";
import { createCandidate } from "@/server/talent";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { CandidateFormFields } from "@/components/CandidateFormFields";
import { PageHeader, btnGhost, btnPrimary } from "@/components/ui";

export const dynamic = "force-dynamic";

/** 人才池: a CV came in — the upload box reads it into the form, one save opens the candidate's file. */
export default async function NewCandidate({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const { error } = await searchParams;
  const me = await currentEmployee();
  if (!can.staff(me)) redirect("/no-access?roles=MD%20/%20HR");
  const [t, c] = await Promise.all([getTranslations("talent"), getTranslations("common")]);
  async function save(f: FormData) {
    "use server";
    await guarded(async () => {
      const who = await currentEmployee();
      const made = await createCandidate(who.code, readCandidateForm(f));
      return { ok: made.name, to: `/people/talent/${made.id}` };
    }, "/people/talent/new");
  }
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/people/talent", label: t("back") }} title={t("newTitle")} actions={<><Link href="/people/talent" className={btnGhost}>{c("cancel")}</Link><button form="f" className={btnPrimary}>{c("save")}</button></>} />
      <Flash error={error} />
      {error?.startsWith("TALENT_EXISTS:") && <Link href={`/people/talent/${error.split(":")[1]}`} className="inline-block text-sm text-blue hover:underline">{t("openExisting")} →</Link>}
      <UploadRecognize kind="candidate" formId="f" title={t("upTitle")} hint={t("upHint")} lineFields={{ fromYm: "cf", toYm: "ct", company: "cc", title: "cj", summary: "cs" }} />
      <form id="f" action={save} className="space-y-4">
        <CandidateFormFields />
      </form>
    </div>
  );
}
