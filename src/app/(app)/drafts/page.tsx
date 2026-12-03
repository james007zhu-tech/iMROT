import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { localIso } from "@/lib/dates";
import { currentEmployee } from "@/server/auth";
import { draftBox, dropFormDraft, DRAFT_DAYS, type DraftRow } from "@/server/drafts";
import { guarded } from "@/lib/action-result";
import { Flash } from "@/components/Flash";
import { Card, PageHeader, Table, Tag, btnGhost } from "@/components/ui";
import { DraftForget } from "@/components/DraftForget";

/**
 * 草稿箱 (朱总 2026-12-03 "填了一半的单子保存之后，在哪里找？右上角增加一个统一的草稿箱来存储未完成的草稿").
 * Two lists, both the person's own: documents that hold a number and are not issued yet, and forms that were being
 * typed and never saved. A row leads back to where the work stopped. An unsaved form may be dropped here; a document
 * with a number is never deleted (表单允许修改，不允许删除) — it is finished or voided on its own page.
 */
export default async function Drafts({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const { ok, error } = await searchParams;
  const [u, me] = await Promise.all([getTranslations("ui"), currentEmployee()]);
  const { docs, forms } = await draftBox(me);
  const when = (d: Date) => (d.getTime() ? localIso(d)!.slice(0, 16).replace("T", " ") : "—");
  async function drop(key: string) {
    "use server";
    await guarded(async () => { const who = await currentEmployee(); await dropFormDraft(who.id, key); return "dropped"; }, "/drafts");
  }
  const row = (r: DraftRow) => (
    <tr key={r.key ?? r.no}>
      <td className="whitespace-nowrap">{r.kind === "FORM" ? <Tag>{u("draftKind_FORM")}</Tag> : <Tag hot>{u(`draftKind_${r.kind}`)}</Tag>}</td>
      <td><Link href={r.href} className="font-semibold text-blue hover:underline">{r.kind === "FORM" ? r.title : <span className="font-mono">{r.title}</span>}</Link>{r.about ? <span className="ml-2 text-xs text-navy/65">{r.about}</span> : null}</td>
      <td className="whitespace-nowrap text-sm text-navy/70">{when(r.at)}</td>
      <td className="whitespace-nowrap text-right"><Link href={r.href} className={btnGhost}>{u("draftContinue")}</Link>{r.kind === "FORM" && r.key ? <form action={drop.bind(null, r.key)} className="ml-2 inline"><DraftForget draftKey={r.key} label={u("draftDropOne")} /></form> : null}</td>
    </tr>);
  return (
    <div className="space-y-4">
      <PageHeader title={u("draftBox")} />
      <Flash ok={ok} error={error} />
      <Card title={`${u("draftDocs")} · ${docs.length}`}>
        {docs.length ? <div className="overflow-x-auto"><Table head={[u("draftType"), u("draftWhat"), u("draftSavedAt"), ""]}>{docs.map(row)}</Table></div> : <p className="text-sm text-navy/65">{u("draftDocsNone")}</p>}
        <p className="mt-2 text-xs text-navy/65">{u("draftDocsNote")}</p>
      </Card>
      <Card title={`${u("draftForms")} · ${forms.length}`}>
        {forms.length ? <div className="overflow-x-auto"><Table head={[u("draftType"), u("draftWhat"), u("draftSavedAt"), ""]}>{forms.map(row)}</Table></div> : <p className="text-sm text-navy/65">{u("draftFormsNone")}</p>}
        <p className="mt-2 text-xs text-navy/65">{u("draftFormsNote", { days: DRAFT_DAYS })}</p>
      </Card>
    </div>
  );
}
