import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { MAP_STATES, mayMap, type MapState } from "@/server/customer-map";
import { deviceRows } from "@/server/customer-map-list";
import { localIso } from "@/lib/dates";
import { TableAlign } from "@/components/TableAlign";

export const dynamic = "force-dynamic";

/** Links between the board and its lists are plain links: each opens as a page of its own, which is what a kept or shared address does too. */
/** 下钻 (开发说明 §13.5): the machines behind a number of the map — one row each, with where it is, for how long, and its chain of documents. The filters are in the address: the same link shows the same list to a colleague (within what they may see). */
export default async function Devices({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const q = await searchParams;
  const me = await currentEmployee();
  if (!mayMap(me)) redirect("/no-access?roles=MD");
  const state = (MAP_STATES as readonly string[]).includes(q.state ?? "") ? (q.state as MapState) : "inhouse";
  const [u, t, os] = await Promise.all([getTranslations("ui"), getTranslations("common"), getTranslations("orderStatus")]);
  const { rows, title, period } = await deviceRows(me, { ...q, state });
  const qs = new URLSearchParams(Object.entries({ ...q, state }).filter(([, v]) => v) as [string, string][]).toString();
  const day = (d: Date) => localIso(d)?.slice(0, 10) ?? "";
  const doc = (d?: { no: string; href: string }) => (d ? <Link href={d.href} className="font-mono text-blue hover:underline">{d.no}</Link> : <span className="text-navy/40">—</span>);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2"><a href="/dashboard" className="inline-flex min-h-10 items-center rounded-lg border bg-white px-3">←</a>
        <h1 className="text-xl font-bold text-navy">{u(`cm_${state}`)} <span className="tabular-nums" data-count>{rows.filter((r) => !r.unrepaired).length}</span></h1>
        <span className="text-sm text-navy/70">{[title, state === "done" ? `${day(period.from)} – ${day(new Date(period.to.getTime() - 86_400_000))}` : ""].filter(Boolean).join(" · ")}</span>
        <a href={`/dashboard/devices/export?${qs}`} className="ml-auto rounded-lg border bg-white px-3 py-2 text-sm font-semibold" data-export>{u("cmExport")}</a></div>
      <nav className="flex flex-wrap gap-1 text-sm">{MAP_STATES.map((k) => <a key={k} href={`/dashboard/devices?${new URLSearchParams({ ...(Object.fromEntries(Object.entries(q).filter(([, v]) => v)) as Record<string, string>), state: k }).toString()}`} className={`rounded-full border px-3 py-1 ${k === state ? "border-navy bg-navy text-white" : "bg-white"}`}>{u(`cm_${k}`)}</a>)}</nav>
      <div className="overflow-x-auto rounded-xl border bg-white"><table className="w-full min-w-[900px] text-sm" data-devices>
        <TableAlign />
        <thead><tr className="border-b text-left text-xs text-navy/70">{["ATH", u("cmColModel"), "S/N", u("cmColSite"), u("cmColHolder"), u("cmColSince"), u("cmColDays"), "ERTH", "INTH / PRTH", "QTTH", "RPTH / POTH", "DNTH", "IVTH"].map((h) => <th key={h} className="whitespace-nowrap px-2.5 py-2 font-semibold">{h}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={`${r.assetCode}${i}`} className={`border-b border-hair ${r.late ? "bg-[#FFFAF2]" : ""}`}>
          <td className="whitespace-nowrap px-2.5 py-2">{r.assetCode.startsWith("—") ? "—" : <Link href={`/assets/${r.assetCode}`} className="font-mono text-blue hover:underline">{r.assetCode}</Link>}</td>
          <td className="px-2.5 py-2">{[t.has(r.type) ? t(r.type) : r.type, r.model].filter(Boolean).join(" · ")}</td><td className="px-2.5 py-2 font-mono text-xs">{r.serial}</td>
          <td className="px-2.5 py-2">{r.customerName}{r.siteName ? ` · ${r.siteName}` : ""}{r.location ? <span className="text-navy/60"> · {r.location}</span> : null}</td>
          <td className="px-2.5 py-2">{r.holder === "DCIT" ? "DCiT" : r.holder === "CUSTOMER" ? u("cmAtCustomer") : r.holder === "SITE" ? u("cmOnSite") : r.holder}{r.unrepaired ? <span className="ml-1 rounded-full bg-[#FFF1DA] px-1.5 py-0.5 text-[11px] font-semibold text-[#B26A00]">{u("cmUnrepairedTag")}</span> : null}{r.step && os.has(r.step) && state !== "drives" && state !== "done" ? <span className="text-navy/60"> · {os(r.step)}</span> : null}</td>
          <td className="whitespace-nowrap px-2.5 py-2">{r.since ? day(r.since) : ""}</td><td className="px-2.5 py-2 tabular-nums">{state === "drives" ? "" : r.days}</td>
          <td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.er)}</td><td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.inth ?? r.docs.prth)}</td><td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.qt)}</td><td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.rpth ?? r.docs.poth)}</td><td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.dn)}</td><td className="whitespace-nowrap px-2.5 py-2">{doc(r.docs.iv)}</td>
        </tr>)}</tbody></table>
        {rows.length === 0 && <p className="p-6 text-center text-sm text-navy/60">{u("cm_nothing")}</p>}</div>
      {state === "drives" && rows.length >= 2000 && <p className="text-xs text-navy/60">{u("cmFirst2000")}</p>}
    </div>
  );
}
