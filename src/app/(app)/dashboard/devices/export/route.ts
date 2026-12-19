/** 设备清单导出 (开发说明 §13.5): the list on the page as a CSV that Excel opens (UTF-8 with BOM). No money in it. */
import { NextResponse } from "next/server";
import { currentEmployee } from "@/server/auth";
import { MAP_STATES, mayMap, type MapState } from "@/server/customer-map";
import { deviceRows } from "@/server/customer-map-list";

export async function GET(req: Request) {
  const me = await currentEmployee();
  if (!mayMap(me)) return new NextResponse("no access", { status: 403 });
  const q = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string>;
  const state = (MAP_STATES as readonly string[]).includes(q.state ?? "") ? (q.state as MapState) : "inhouse";
  const { rows } = await deviceRows(me, { ...q, state });
  const cell = (v: unknown) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = ["ATH", "Type", "Model", "Serial", "Customer", "Plant", "Position", "Holder", "Since", "Days", "Unrepaired", "ERTH", "INTH", "PRTH", "QTTH", "RPTH", "POTH", "DNTH", "IVTH"];
  const body = rows.map((r) => [r.assetCode, r.type, r.model, r.serial, r.customerName, r.siteName, r.location, r.holder, r.since ? r.since.toISOString().slice(0, 10) : "", state === "drives" ? "" : r.days, r.unrepaired ? "yes" : "", r.docs.er?.no, r.docs.inth?.no, r.docs.prth?.no, r.docs.qt?.no, r.docs.rpth?.no, r.docs.poth?.no, r.docs.dn?.no, r.docs.iv?.no].map(cell).join(","));
  return new NextResponse("\uFEFF" + [head.join(","), ...body].join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="devices-${state}-${new Date().toISOString().slice(0, 10)}.csv"` } });
}
