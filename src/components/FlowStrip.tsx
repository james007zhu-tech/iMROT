/**
 * 业务流程条 — 按客户定流程 (朱总 2026-12-29: "KA 每个客户的业务流程都不一样，且根据业务模式来调整"). On the page of an order
 * whose customer has its own flow (or runs on that of the customer whose accounts act for it): the customer's own road,
 * step by step — done with its date, where the order stands now, what is still to come, and what is planned but not
 * built yet. The supplier's line (its report, its invoice, its payment) runs beside it on a row of its own.
 * It stands where the status bar stands on other orders (one strip of progress on a page, not two); an order on the
 * standard flow keeps the status bar.
 */
import { getTranslations } from "next-intl/server";
import { localIso } from "@/lib/dates";
import type { StripStep } from "@/lib/flow";
import type { OrderFlow } from "@/server/flow";

export async function FlowStrip({ flow: f }: { flow: OrderFlow }) {
  if (f.from === "standard") return null;
  const t = await getTranslations("flow");
  // the step as the flow names it — the short words of the flow itself (取货、外送、订单 …), not the board's "waiting for …"
  const name = (k: string) => (t.has(`short.${f.key}_${k}`) ? t(`short.${f.key}_${k}`) : t.has(`short.${k}`) ? t(`short.${k}`) : t.has(`step.${k}`) ? t(`step.${k}`) : k);
  const chip = (s: StripStep, i: number) => (
    <li key={s.key} className="flex shrink-0 items-center gap-1">
      {i > 0 && <span aria-hidden className={s.state === "done" ? "text-navy" : "text-navy/30"}>→</span>}
      <span data-flow-step={s.key} data-state={s.state} aria-current={s.state === "now" ? "step" : undefined}
        className={`whitespace-nowrap rounded-full border px-2 py-0.5 ${s.state === "done" ? "border-navy/45 bg-blue/8 text-navy" : s.state === "now" ? "border-blue bg-blue font-semibold text-white" : s.state === "soon" ? "border-dashed border-navy/35 text-navy/60" : s.state === "skipped" ? "border-navy/20 text-navy/45 line-through" : "border-navy/25 text-navy/75"}`}>
        {s.state === "done" ? "✓ " : ""}{name(s.key)}
        {s.state === "done" && s.at ? <span className="ml-1 text-navy/60">{localIso(s.at)?.slice(5, 10)}</span> : s.state === "now" ? ` · ${t("stripNow")}` : s.state === "soon" ? ` · ${t("stripSoon")}` : ""}
      </span>
    </li>
  );
  return (
    <section data-flow-strip={f.key} aria-label={t("stripTitle")} className="rounded-xl border bg-white px-3 py-2 text-xs">
      <div className="mb-1 flex flex-wrap items-baseline gap-2">
        <span className="font-semibold text-navy">{t("stripTitle")}</span>
        <span className="text-navy/70">{f.from === "own" ? t("stripOwn") : t("stripKin", { name: f.holder ?? "" })} · {t(`pb.${f.key}`)} · {t("stripVersion", { v: f.version })}</span>
      </div>
      <ol className="flex items-center gap-1 overflow-x-auto p-0.5 xl:flex-wrap xl:gap-y-1 xl:overflow-visible">{f.main.map(chip)}</ol>
      {f.side.length > 0 && <div className="mt-1 flex items-center gap-2 border-t border-hair pt-1">
        <span className="shrink-0 text-navy/70">{t("stripSide")}</span>
        <ol className="flex items-center gap-1 overflow-x-auto p-0.5 xl:flex-wrap xl:overflow-visible">{f.side.map(chip)}</ol>
      </div>}
    </section>
  );
}
