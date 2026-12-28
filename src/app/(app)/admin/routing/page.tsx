import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { guarded } from "@/lib/action-result";
import { ASSET_TYPES, DEFAULT_ROUTE } from "@/lib/routing";
import { currentEmployee } from "@/server/auth";
import { repairLeads, routingTable, setRepairLead, setRoutingRule } from "@/server/intake-route";
import { Flash } from "@/components/Flash";
import { PageHeader, Card, Tag, btnGhost, inputCls } from "@/components/ui";

export const dynamic = "force-dynamic";

/**
 * 维修方式 (流程简化 §2.3, 朱总 2026-12-19) — the MD only. Machine type → 自修 / 合作维修 → default partner: what the
 * system chooses by itself when a machine comes in. Below it, the 维修主管: who gets the INTH the system opens.
 */
export default async function Routing({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string }> }) {
  const sp = await searchParams;
  const [u, c, me] = await Promise.all([getTranslations("ui"), getTranslations("common"), currentEmployee()]);
  if (!hasRole(me, "MD")) notFound();
  const [table, leads, partners, staff] = await Promise.all([
    routingTable(), repairLeads(),
    prisma.supplier.findMany({ where: { isPartner: true, active: true }, orderBy: { name: "asc" }, select: { id: true, name: true, capabilities: true } }),
    prisma.employee.findMany({ where: { active: true, kind: "CARBON" }, orderBy: { code: "asc" }, select: { code: true, name: true, nameLocal: true, repairLead: true } }),
  ]);
  async function saveRule(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await setRoutingRule({ actorCode: a.code, assetType: String(f.get("assetType") ?? ""), mode: f.get("mode") === "PARTNER" ? "PARTNER" : "SELF", supplierId: String(f.get("supplierId") ?? "") || null }); return "saved"; }, "/admin/routing");
  }
  async function carriers(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await (await import("@/server/pick-list")).setPickList({ key: "CARRIER", items: String(f.get("items") ?? "").split(/\r?\n/), actorCode: a.code }); return "saved"; }, "/admin/routing");
  }
  const carrierList = await (await import("@/server/pick-list")).pickList("CARRIER");
  async function lead(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await setRepairLead({ actorCode: a.code, employeeCode: String(f.get("employeeCode") ?? ""), on: f.get("on") === "1" }); return "saved"; }, "/admin/routing");
  }
  return (
    <div className="space-y-4">
      <PageHeader title={u("rtPageTitle")} />
      <Flash ok={sp.ok} error={sp.error} />
      <Card title={<>{u("rtTableTitle")} <Tag>{u("mdOnly")}</Tag></>}>
        <p className="mb-3 text-xs text-navy/70">{u("rtTableHint")}</p>
        <div className="space-y-2">
          {ASSET_TYPES.map((t) => { const r = table[t]; return (
            <form key={t} action={saveRule} className="grid grid-cols-1 items-center gap-2 rounded-lg border px-3 py-2 text-sm md:grid-cols-[10rem_10rem_1fr_auto]">
              <input type="hidden" name="assetType" value={t} />
              <b className="text-navy">{c.has(t) ? c(t) : t}{!r.own && <span className="ml-2 text-xs font-normal text-navy/55">{u("rtBuiltIn")}</span>}</b>
              <select name="mode" defaultValue={r.mode} aria-label={u("rtTitle")} className={inputCls}><option value="SELF">{u("rtSelf")}</option><option value="PARTNER">{u("rtPartner")}</option></select>
              <select name="supplierId" defaultValue={r.partnerId ?? ""} aria-label={u("rtPickPartner")} className={inputCls}><option value="">{u("rtNoPartner")}</option>{partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
              <button className={btnGhost}>{c("save")}</button>
              {r.mode !== DEFAULT_ROUTE[t] && <span className="text-xs text-navy/60 md:col-span-4">{u("rtDiffers", { way: u(DEFAULT_ROUTE[t] === "PARTNER" ? "rtPartner" : "rtSelf") })}</span>}
            </form>
          ); })}
        </div>
      </Card>
      <Card title={u("rtLeadTitle")}>
        <p className="mb-3 text-xs text-navy/70">{u("rtLeadHint")}</p>
        <ul className="mb-3 space-y-1.5">{leads.length === 0 && <li className="text-sm text-[#8A5200]">{u("rtLeadNone")}</li>}{leads.map((p) => <li key={p.code} className="flex items-center gap-3 rounded-lg border px-3 py-2 text-sm"><span className="flex-1"><span className="font-mono text-navy/70">{p.code}</span> {p.nameLocal || p.name}</span><form action={lead}><input type="hidden" name="employeeCode" value={p.code} /><input type="hidden" name="on" value="0" /><button className="text-sm text-navy/70 underline">{u("rtLeadRemove")}</button></form></li>)}</ul>
        <form action={lead} className="flex flex-wrap items-center gap-2"><input type="hidden" name="on" value="1" />
          <select name="employeeCode" required aria-label={u("rtLeadTitle")} className={`${inputCls} max-w-md`}><option value="">—</option>{staff.filter((p) => !p.repairLead).map((p) => <option key={p.code} value={p.code}>{p.code} {p.nameLocal || p.name}</option>)}</select>
          <button className={btnGhost}>{u("rtLeadAdd")}</button>
        </form>
      </Card>
      {/* 运输方式 (朱总 2026-12-28): the list the 送修 and 取回 forms offer — the company's own data, kept here and not in the code */}
      <Card title={u("carrierListTitle")}>
        <p className="mb-2 text-xs text-navy/70">{u("carrierListHint")}</p>
        <form action={carriers} data-nodraft data-carriers className="flex flex-wrap items-end gap-2"><textarea name="items" rows={Math.max(5, carrierList.length + 1)} defaultValue={carrierList.join("\n")} className={`${inputCls} max-w-md`} /><button className={btnGhost}>{c("save")}</button></form>
      </Card>
    </div>
  );
}
