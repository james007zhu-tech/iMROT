/**
 * 客户页「业务流程」 — 按客户定流程 (朱总 2026-12-29): which flows this customer's orders run on. A walk-in customer runs on
 * the standard flows; a KA has its own, one per business mode, and the MD keeps them here — a step on or off, its usual
 * days. Gates (POTH approval, tax invoice, money in and out) cannot be switched off. Everyone who may open the customer
 * reads the flows; only the MD changes them (the server checks again).
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { GATES, type Step } from "@/lib/flow";
import { guarded } from "@/lib/action-result";
import { currentEmployee } from "@/server/auth";
import { closeCustomerFlows, customerFlows, openCustomerFlows, saveCustomerFlow } from "@/server/flow";
import { Card, Tag, btnBlue, btnGhost, inputCls } from "./ui";
import { TableAlign } from "@/components/TableAlign";

export async function CustomerFlowCard({ customerId, code, md }: { customerId: string; code: string; md: boolean }) {
  const [f, t] = await Promise.all([customerFlows(customerId), getTranslations("flow")]);
  const back = `/customers/${code}`; // no #anchor: `guarded` appends ?ok= after it
  async function open() {
    "use server";
    await guarded(async () => { await openCustomerFlows(customerId, (await currentEmployee()).code); return "flowOpened"; }, back);
  }
  async function close() {
    "use server";
    await guarded(async () => { await closeCustomerFlows(customerId, (await currentEmployee()).code); return "flowClosed"; }, back);
  }
  async function save(fd: FormData) {
    "use server";
    await guarded(async () => {
      const keys = fd.getAll("step").map(String);
      const edits = keys.map((step) => { const d = Number(fd.get(`days_${step}`)); return { step, off: fd.get(`on_${step}`) !== "on", ...(Number.isFinite(d) && d > 0 ? { days: d } : {}) }; });
      const r = await saveCustomerFlow(customerId, String(fd.get("key") ?? ""), edits, (await currentEmployee()).code);
      return r.changed.length ? "flowSaved" : "flowSame";
    }, back);
  }
  const nameOf = (pb: string) => (k: string) => (t.has(`short.${pb}_${k}`) ? t(`short.${pb}_${k}`) : t.has(`short.${k}`) ? t(`short.${k}`) : t.has(`step.${k}`) ? t(`step.${k}`) : k);
  const shown = (steps: Step[]) => steps.filter((s) => !s.off);
  const line = (pb: string, steps: Step[]) => shown(steps).filter((s) => !s.lane).map((s) => nameOf(pb)(s.key)).join(" → ");
  return (
    <Card title={<span id="flows">{t("custTitle")} <Tag>{f.from === "own" ? t("stripOwn") : f.from === "kin" ? t("stripKin", { name: f.holder?.name ?? "" }) : t("custStd")}</Tag></span>}>
      {f.from === "standard" && <div className="space-y-2 text-sm">
        <p className="text-navy/80">{t("custStdSay")}</p>
        {md && <form action={open} data-nodraft className="flex flex-wrap items-center gap-3"><button data-flow-open className={btnBlue}>{t("custOpen")}</button><span className="text-xs text-navy/70">{t("custOpenHint")}</span></form>}
      </div>}
      {f.from === "kin" && f.holder && <p className="text-sm text-navy/80">{t("custKinSay", { name: f.holder.name })} <Link href={`/customers/${f.holder.code}#flows`} className="font-semibold text-blue underline-offset-2 hover:underline">{f.holder.code} →</Link></p>}
      {f.from !== "standard" && <div className="mt-1 space-y-2">
        {f.flows.filter((x) => x.book).map(({ key, book }) => {
          const steps = book!.steps, main = shown(steps).filter((s) => !s.lane), side = shown(steps).filter((s) => s.lane);
          const name = nameOf(key);
          return (
            <details key={key} data-flow={key} className="rounded-lg border border-hair px-3 py-2 text-sm">
              <summary className="cursor-pointer">
                <span className="font-semibold text-navy">{t(`pb.${key}`)}</span>
                <span className="ml-2 text-xs text-navy/70">{t("stripVersion", { v: book!.version })} · {t("custSteps", { n: main.length })}{side.length ? ` · ${t("custSideSteps", { n: side.length })}` : ""}</span>
                <span className="mt-0.5 block text-xs text-navy/75">{line(key, steps)}</span>
              </summary>
              {md && f.from === "own" ? <form action={save} data-nodraft className="mt-2">
                <input type="hidden" name="key" value={key} />
                <table className="w-full text-left text-xs">
                  <TableAlign />
                  <thead><tr className="text-navy/70"><th className="w-12 py-1 font-semibold">{t("cfOn")}</th><th className="font-semibold">{t("cfStep")}</th><th className="font-semibold">{t("cfWho")}</th><th className="w-24 font-semibold">{t("cfDays")}</th></tr></thead>
                  <tbody>{steps.map((s) => (
                    <tr key={s.key} className={`border-t border-hair ${s.off ? "text-navy/50" : ""}`}>
                      <td className="py-1"><input type="hidden" name="step" value={s.key} />{GATES.has(s.key)
                        ? <><input type="hidden" name={`on_${s.key}`} value="on" /><input type="checkbox" checked disabled readOnly aria-label={name(s.key)} className="h-4 w-4" /></>
                        : <input type="checkbox" name={`on_${s.key}`} defaultChecked={!s.off} aria-label={name(s.key)} className="h-4 w-4" />}</td>
                      <td>{name(s.key)}{s.lane ? <span className="ml-1.5 text-navy/60">· {t("stripSide")}</span> : null}{s.soon ? <span className="ml-1.5 text-navy/60">· {t("stripSoon")}</span> : null}{GATES.has(s.key) ? <span className="ml-1.5 text-navy/60">· {t("gate")}</span> : null}</td>
                      <td>{t(`holder.${s.holder}`)}</td>
                      <td><input name={`days_${s.key}`} type="number" step="0.5" min="0.5" max="365" defaultValue={s.days} aria-label={`${name(s.key)} ${t("cfDays")}`} className={`${inputCls} !w-20 !py-1`} /></td>
                    </tr>))}</tbody>
                </table>
                <div className="mt-2 flex flex-wrap items-center gap-3"><button data-flow-save={key} className={btnBlue}>{t("custSave")}</button><span className="text-xs text-navy/60">{t("custBy", { who: book!.by })}</span></div>
              </form> : <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-navy/80">{shown(steps).map((s) => <li key={s.key}>{name(s.key)} · {t(`holder.${s.holder}`)} · {s.days}{s.lane ? ` · ${t("stripSide")}` : ""}{s.soon ? ` · ${t("stripSoon")}` : ""}</li>)}</ol>}
            </details>);
        })}
        {f.kin.length > 0 && <p className="text-xs text-navy/75">{t("custShared", { names: f.kin.map((k) => k.name).join("、") })}</p>}
        {md && f.from === "own" && <form action={close} data-nodraft className="flex flex-wrap items-center gap-3 border-t border-hair pt-2"><button data-flow-close className={btnGhost}>{t("custClose")}</button><span className="text-xs text-navy/70">{t("custCloseHint")}</span></form>}
      </div>}
    </Card>
  );
}
