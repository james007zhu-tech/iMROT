import Link from "next/link";
import { localIso } from "@/lib/dates";
import type { SourceRow } from "@/server/sources";

/** One waiting list to start a document from (see server/sources.ts): a tap on a row opens the form for that machine. */
export function SourceList({ rows, href, empty, labels }: { rows: SourceRow[]; href: (r: SourceRow) => string; empty: string; labels?: { inspected: string; notInspected: string } }) {
  if (!rows.length) return <p className="text-sm text-navy/70">{empty}</p>;
  return (
    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
      {rows.map((r) => (
        <Link key={r.key} href={href(r)} className="block rounded-lg border border-hair bg-white px-3 py-2 text-sm hover:border-blue">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <b className="font-mono text-blue">{r.docNo}</b><span className="text-xs text-navy/60">{localIso(r.at)!.slice(0, 16).replace("T", " ")}</span>
            {r.orderNo && <span className="rounded-full bg-blue/12 px-2 py-0.5 font-mono text-[11px] text-navy">{r.orderNo}</span>}
            {labels && r.tag && <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${r.tag === "inspected" ? "bg-blue/12 text-navy" : "bg-[#FFF4E5] text-[#9A5B00]"}`}>{labels[r.tag]}</span>}
          </span>
          <span className="block truncate"><span className="font-mono">{r.assetCode}</span> {r.model}{r.serial ? <span className="text-xs text-navy/60"> · S/N {r.serial}</span> : null}{r.customer ? ` · ${r.customer}` : ""}</span>
          {r.say && <span className="block truncate text-xs text-navy/60">{r.say}</span>}
        </Link>
      ))}
    </div>
  );
}
