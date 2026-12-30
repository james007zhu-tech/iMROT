/**
 * 作废这张单 (朱总 2026-12-30, ruling C) — on the order's page. A waiting ask is shown to everyone who opens the order,
 * with the MD's yes / no; a voided order says why and which order was kept; otherwise MD and Sales find the form
 * folded at the bottom (it is the exception, not a step). Rules: src/server/order-void.ts.
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { currentEmployee } from "@/server/auth";
import { askVoidOrder, decideVoidOrder, voidBlocks, type VoidAsk } from "@/server/order-void";
import { More } from "./More";
import { Field, Grid, btnBlue, btnGhost, inputCls } from "./ui";

export async function OrderVoid({ order }: { order: { id: string; no: string; status: string; voidAsk: unknown; voidedAt: Date | null; voidReason: string | null; duplicateOfNo: string | null } }) {
  const [u, me] = await Promise.all([getTranslations("ui"), currentEmployee()]);
  const no = order.no, back = `/service-orders/${no}`;
  const kept = (n: string | null | undefined) => (n ? <> · {u.rich("ovDupNote", { no: () => <Link href={`/service-orders/${n}`} className="font-mono text-blue underline-offset-2 hover:underline">{n}</Link> })}</> : null);
  if (order.voidedAt) return <p data-void-done className="rounded-lg border border-navy/25 bg-white px-3 py-2 text-sm text-navy/85">{u("ovDone", { reason: order.voidReason ?? "—" })}{kept(order.duplicateOfNo)}</p>;
  async function ask(f: FormData) {
    "use server";
    await guarded(async () => { const r = await askVoidOrder({ no, actorCode: (await currentEmployee()).code, reason: String(f.get("reason") ?? ""), duplicateOf: String(f.get("duplicateOf") ?? "") || undefined }); return r.state === "VOIDED" ? "voidDone" : "voidAsked"; }, back);
  }
  async function decide(f: FormData) {
    "use server";
    await guarded(async () => { const r = await decideVoidOrder({ no, actorCode: (await currentEmployee()).code, approve: f.get("go") === "yes" }); return r.state === "VOIDED" ? "voidDone" : "voidRefused"; }, back);
  }
  const waiting = order.voidAsk as VoidAsk | null;
  if (waiting) return (
    <div data-void-ask className="rounded-lg border border-alarm/50 bg-white px-3 py-2 text-sm">
      <p>{u("ovWaiting", { who: waiting.byName, reason: waiting.reason })}{kept(waiting.duplicateOf)}</p>
      {hasRole(me, "MD") && <form action={decide} data-nodraft className="mt-2 flex gap-2"><button name="go" value="yes" data-void-approve className={btnBlue}>{u("ovApprove")}</button><button name="go" value="no" className={btnGhost}>{u("ovRefuse")}</button></form>}
    </div>);
  if (!hasRole(me, "MD", "SALES") || order.status === "CANCELLED") return null;
  const blocks = await voidBlocks(order);
  return (
    <More label={u("ovTitle")} className="bg-white">
      <p className="text-sm text-navy/80">{u("ovSay")}</p>
      {blocks.length ? <p data-void-blocked className="mt-2 text-sm text-navy/85">{u("ovBlocked", { why: blocks.map((b) => (u.has(`vb_${b}`) ? u(`vb_${b}`) : b)).join("、") })}</p>
        : <form action={ask} data-nodraft className="mt-2">
          <Grid cols={2}>
            <Field label={u("ovReason")}><input name="reason" data-void-reason className={inputCls} /></Field>
            <Field label={u("ovDupOf")}><input name="duplicateOf" className={`${inputCls} font-mono`} /></Field>
          </Grid>
          <button data-void-go className={`${btnGhost} mt-3`}>{u(hasRole(me, "MD") ? "ovNowGo" : "ovAskGo")}</button>
        </form>}
    </More>
  );
}
