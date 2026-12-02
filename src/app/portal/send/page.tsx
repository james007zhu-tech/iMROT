import Link from "next/link";
import { redirect } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { currentContact } from "@/server/auth";
import { PendingButton } from "@/components/PendingButton";
import { sendFiles } from "@/server/portal-desk";
import { takeFiles } from "@/server/portal-files";
import { errorCode } from "@/lib/errors";
import { topicOf } from "@/lib/portal";

export const dynamic = "force-dynamic";

/** 上传询价、订单文件: the papers go to sales with what the customer wrote; a person answers. (Reading them into lines comes with the next step of the portal.) */
export default async function Send({ searchParams }: { searchParams: Promise<{ e?: string; d?: string; k?: string }> }) {
  const { e, d, k } = await searchParams;
  const topic = topicOf(k === "LIST" ? "REPAIR_LIST" : k);
  const me = await currentContact();
  const u = await getTranslations("ui");
  async function go(form: FormData) {
    "use server";
    const me = await currentContact();
    let id = "";
    try { id = await sendFiles(me, { files: await takeFiles(form, "files", "ask", 10), note: String(form.get("note") ?? ""), companyId: String(form.get("company") ?? "") || undefined, topic: String(form.get("topic") ?? ""), refNo: String(form.get("refNo") ?? ""), locale: await getLocale(), pickup: form.get("place") != null ? { place: String(form.get("place") ?? "").trim() || undefined, wish: String(form.get("wish") ?? "").trim() || undefined, who: String(form.get("who") ?? "").trim() || undefined } : undefined }); }
    catch (err) { const c = errorCode(err); redirect(`/portal/send?k=${encodeURIComponent(String(form.get("topic") ?? ""))}&e=${encodeURIComponent(c.split(":")[0])}&d=${encodeURIComponent(c.split(":").slice(1).join(":").slice(0, 80))}`); }
    redirect(`/portal/requests/${id}`);
  }
  const box = "mt-1 w-full rounded border px-3 py-3 text-base font-normal", lab = "block text-sm font-semibold";
  return (
    <form action={go} className="space-y-3">
      <div className="flex items-center gap-2"><Link href="/portal" className="inline-flex min-h-11 items-center rounded-lg border border-navy/45 bg-white px-3">←</Link><h1 className="text-lg font-bold">{u(`topic_${topic}`)}</h1></div>
      <input type="hidden" name="topic" value={topic} />
      <p className="rounded-lg border bg-white p-3 text-sm text-navy/80">{u(`sendHint_${topic}`)}</p>
      <div className="space-y-3 rounded-lg border bg-white p-4">
        <label className={lab}>{u("sendFiles")} *<input type="file" name="files" accept="image/*,application/pdf" multiple required className="mt-1 block w-full text-sm font-normal file:mr-3 file:rounded file:border file:border-navy/40 file:bg-white file:px-3 file:py-2" /></label>
        <label className={lab}>{u(topic === "PO" ? "sendPoNo" : "sendRefNoOpt")}{topic === "PO" ? " *" : ""}<input name="refNo" required={topic === "PO"} autoComplete="off" inputMode={topic === "PO" ? "numeric" : undefined} className={`${box} font-mono`} /></label>
        {topic === "PO" && me.companies.some((c) => c.poPrefixes.length) ? <p className="text-xs text-navy/70">{me.companies.filter((c) => c.poPrefixes.length).map((c) => `${c.poPrefixes.join(" / ")}… = ${c.shortName || c.name}`).join(" · ")}</p> : null}
        {me.companies.length > 1 && <label className={lab}>{u("repCompany")}<select name="company" defaultValue={me.customerId} className={box}>{me.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        {topic === "REPAIR_LIST" && <><label className={lab}>{u("repPlace")}<input name="place" autoComplete="off" className={box} /></label><div className="grid grid-cols-2 gap-3"><label className={lab}>{u("repWish")}<input name="wish" autoComplete="off" className={box} /></label><label className={lab}>{u("repWho")}<input name="who" autoComplete="off" className={box} /></label></div></>}
        <label className={lab}>{u("sendNote")}<textarea name="note" rows={3} placeholder={u("sendNoteHint")} className={box} /></label>
      </div>
      {e && <p className="text-sm text-alert-ink">{u.has(`err_${e}`) ? u(`err_${e}`, { detail: d ?? "" }) : e}</p>}
      <PendingButton className="w-full rounded-lg bg-blue py-4 text-lg font-bold text-white" pending={u("reqSending")}>{u("sendGo")}</PendingButton>
    </form>
  );
}
