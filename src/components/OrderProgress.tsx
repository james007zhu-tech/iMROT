import { useTranslations } from "next-intl";
import { progressOf, type OrderStatus } from "@/lib/lifecycle";

/** The nine words the customer sees (seven for a trade order: nobody is dispatched, nothing is diagnosed). Same component in the internal page and the portal.
 *  A declined order (客户拒绝报价) never walks the nine words: it shows "客户拒绝报价", then "· 已完成" once closed. */
export function OrderProgress({ status, declined = false, mode }: { status: OrderStatus; declined?: boolean; mode?: string | null }) {
  const t = useTranslations("orderStatus");
  const { words: visible, at: step } = progressOf(status, mode);
  if (declined) return <div className="rounded border border-alert bg-alert/10 px-3 py-2 text-sm text-alert-ink">{t("DECLINED")}{status === "CLOSED" ? ` · ${t("CLOSED")}` : ""}</div>;
  if (step < 0) return <div className="rounded border border-alert bg-alert/10 px-3 py-2 text-sm text-alert-ink">{t(status)}</div>;
  return (
    <ol className="flex flex-wrap gap-1 text-xs">
      {visible.map((s, i) => (
        <li key={s} className={`flex items-center gap-1 rounded-full px-2 py-1 ${i < step ? "border border-navy/30 bg-blue/12 text-navy" : i === step ? "border border-blue bg-blue text-white" : "border border-navy/30 bg-white text-navy/70"}`}>
          <span className="font-mono">{i + 1}</span>{t(s)}
        </li>
      ))}
    </ol>
  );
}
