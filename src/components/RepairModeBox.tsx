/**
 * 谁来修 (朱总 2026-12-16): the 维修 / 合作维修 choice on an order, its evidence, and the one form that confirms or changes it.
 *  - "banner": the system filled the mode in (or the evidence disagrees with it) — say so where people will see it first
 *  - "menu":   the 改业务模式 button in the order's header
 *  - "line":   one line under the quote / beside the MD's margin decision, with the change form folded in
 * The form posts to setModeAction; the server decides who may (before the quote: the order's people; after it: the MD).
 */
import { getTranslations } from "next-intl/server";
import { setModeAction } from "@/app/(app)/service-orders/[no]/actions";
import type { modeChangeState } from "@/server/repair-mode";
import { btnBlue, btnGhost, btnPrimary, inputCls } from "@/components/ui";

type St = Awaited<ReturnType<typeof modeChangeState>>;

export async function RepairModeBox({ st, floors, variant, back }: { st: St; floors: Record<string, number>; variant: "banner" | "menu" | "line"; back?: "quote" }) {
  const u = await getTranslations("ui");
  const o = st.order, mode = o.mode, other = st.to;
  const name = (m: string) => u(`mode_${m}`);
  const pct = (m: string) => Math.round((floors[m] ?? 0) * 100);
  const why = st.hint?.why.length ? st.hint.why.map((w) => u(w.k, w.p)) : [];
  const evidence = (
    <ul className="space-y-0.5 text-[13px] text-navy/80">
      {st.hint?.suggest ? <li className="font-semibold text-navy">{u("rmSuggest", { mode: name(st.hint.suggest) })}</li> : <li>{u("rmNone")}</li>}
      {why.map((w, i) => <li key={i}>· {w}</li>)}
      {st.hint?.partners.length ? <li>· {u("rmPartners", { list: st.hint.partners.join("、") })}</li> : null}
    </ul>
  );
  const changeForm = (cls: string) => (
    <form action={setModeAction.bind(null, o.no)} className={cls}>
      {back ? <input type="hidden" name="back" value={back} /> : null}
      <input type="hidden" name="mode" value={other} />
      <div className="text-base font-semibold text-navy">{u("rmChange", { mode: name(other) })}</div>
      <p>{u("rmChangeSay", { no: o.no })}</p>
      <p>{u("rmChangeMargin", { mode: name(other), pct: pct(other) })}</p>
      {st.dropping.length ? <p>{u("rmChangeInquiries", { list: st.dropping.join("、") })}</p> : null}
      {st.mdOnly ? <p className="text-xs text-navy/60">{u("rmMdOnly")}</p> : null}
      {evidence}
      <label className="flex flex-col gap-1 text-[13px]"><span className="text-navy/80">{u("rmReason")}<span className="text-alert"> *</span></span>
        <input name="reason" required placeholder={u(other === "PARTNER_REPAIR" ? "rmReasonPhPartner" : "rmReasonPhOurs")} className={inputCls} /></label>
      <div className="flex justify-end"><button className={btnPrimary}>{u("rmChange", { mode: name(other) })}</button></div>
    </form>
  );

  if (variant === "menu") {
    if (!st.mayChange) return null;
    return (
      <details id="mode" className="relative">
        <summary className={`${btnGhost} cursor-pointer list-none`}>{u("rmChangeTitle")}</summary>
        {changeForm("absolute right-0 z-20 mt-1 w-[26rem] max-w-[calc(100vw-2rem)] space-y-2 rounded-xl border bg-white p-4 text-sm shadow-xl")}
      </details>
    );
  }

  if (variant === "banner") {
    if (!(st.unset || st.doubt) || !st.mayConfirm) return null;
    return (
      <div role="alert" className="space-y-2 rounded-xl border-[1.5px] border-alert bg-alert/10 p-3 text-sm text-navy">
        <div className="text-base font-semibold text-alert-ink">{u("rmTitle")}</div>
        <p>{st.unset ? u("rmUnset", { mode: name(mode) }) : u("rmDoubt", { mode: name(mode), other: name(other) })}</p>
        {evidence}
        <form action={setModeAction.bind(null, o.no)} className="flex flex-wrap items-end gap-2">
          {back ? <input type="hidden" name="back" value={back} /> : null}
          <button name="mode" value={mode} className={btnBlue}>{u("rmConfirm", { mode: name(mode) })}</button>
          {st.mayChange ? <>
            <input name="reason" placeholder={u(other === "PARTNER_REPAIR" ? "rmReasonPhPartner" : "rmReasonPhOurs")} aria-label={u("rmReason")} className={`${inputCls} min-w-56 flex-1`} />
            <button name="mode" value={other} className={btnGhost}>{u("rmChange", { mode: name(other) })}</button>
          </> : null}
        </form>
        {st.mayChange ? <p className="text-xs text-navy/60">{u("rmReasonForChange")}</p> : null}
      </div>
    );
  }

  // line
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-navy">
      <span>{u("rmModeLine", { mode: name(mode), pct: pct(mode) })}</span>
      {st.mayChange ? (
        <details className="relative">
          <summary className="cursor-pointer list-none text-blue underline">{u("rmChange", { mode: name(other) })}</summary>
          {changeForm("absolute left-0 z-20 mt-1 w-[26rem] max-w-[calc(100vw-2rem)] space-y-2 rounded-xl border bg-white p-4 text-sm shadow-xl")}
        </details>
      ) : null}
    </div>
  );
}
