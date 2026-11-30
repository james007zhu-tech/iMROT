import { getTranslations } from "next-intl/server";
import { AiAssistant } from "@/components/AiAssistant";
import Link from "next/link";
import { currentEmployee } from "@/server/auth";
import { hasRole, can } from "@/lib/caps";
import { flowBoard, type FlowRow } from "@/server/flow";

export const dynamic = "force-dynamic";

/**
 * 首页 = the conversation (朱总 2026-11-10: "一个对话框，大家日常 90% 的工作都在这个对话框里完成").
 * The same assistant as the floating button, as the page itself; below it the person's pinned entries.
 * `?ask=` carries a question from the message centre and is sent on arrival.
 */
export default async function Home({ searchParams }: { searchParams: Promise<{ ask?: string }> }) {
  const { ask } = await searchParams;
  const me = await currentEmployee();
  const t = await getTranslations("home");
  const hour = (new Date().getUTCHours() + 7) % 24; // DCiT works on Thailand time
  const hello = t(hour < 11 ? "morning" : hour < 17 ? "afternoon" : "evening", { name: (me.nameLocal || me.name).split(/\s+/)[0] });
  const suggestions = ["s1", "s2", "s3", "s4", "s5", "s6"].map((k) => t(k));
  // 调度 (2026-11-30): what waits for this person is on the first screen — worked out from the documents, longest overdue first
  const f = await getTranslations("flow");
  const all: FlowRow[] = await flowBoard(me).catch(() => []);
  const mine = all.filter((r) => r.ownerId === me.id && r.holder !== "SYSTEM");
  const wide = hasRole(me, "MD") || can.allOrders(me);
  const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1));
  const brief = all.length === 0 && !mine.length ? null : (
    <div className="mx-auto mb-5 w-full max-w-xl rounded-2xl border border-navy/15 bg-white px-4 py-3 text-left text-[13.5px] text-navy">
      <div className="flex items-baseline justify-between gap-2">
        <b>{mine.length ? f("briefTodo", { n: mine.length }) : f("briefNone")}</b>
        <Link href={mine.length ? "/flow?who=me" : "/flow"} className="shrink-0 whitespace-nowrap text-xs text-blue hover:underline">{f("briefOpen")} →</Link>
      </div>
      {mine.length > 0 && (
        <ul className="mt-1.5 space-y-1">
          {mine.slice(0, 4).map((r) => (
            <li key={r.no} className="flex gap-2">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${r.late >= 2 ? "bg-alert" : r.late === 1 ? "bg-[#F2A33A]" : "bg-navy/25"}`} />
              <Link prefetch={false} href={r.href} className="min-w-0 hover:underline"><span className="font-mono text-[12.5px]">{r.no}</span> <span className="text-navy/70">{r.customer}</span>：{f("briefLine", { step: f(`step.${r.step}`), days: num(r.daysIn), usual: num(r.usual) })}</Link>
            </li>
          ))}
          {mine.length > 4 && <li className="pl-4 text-xs text-navy/55">{f("briefMore", { n: mine.length - 4 })}</li>}
        </ul>
      )}
      {wide && all.length > 0 && <div className="mt-2 border-t border-hair pt-2 text-xs text-navy/65">{f("briefAll", { n: all.length, late: all.filter((r) => r.late > 0).length })}</div>}
    </div>
  );
  return (
    <div>
      <AiAssistant key={ask ?? ""} scope="staff" variant="page" greeting={hello} suggestions={suggestions} seed={ask} brief={brief} />
    </div>
  );
}
