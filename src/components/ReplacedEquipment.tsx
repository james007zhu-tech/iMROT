/**
 * 被换设备 (开发说明 §14) on a trade order's page: the 是 / 否 question, and for 是 each goods line with the machine(s) it
 * replaces — pick one of the customer's machines (search by serial number or ATH), or open one on the spot.
 */
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { hasRole } from "@/lib/caps";
import { saveUpload } from "@/lib/uploads";
import { attachReplaced, createAndAttach, detachReplaced, replacementsOf, setReplaces } from "@/server/replacement";
import { Card, Tag, btnGhost, btnPrimary, inputCls } from "@/components/ui";

const TYPES = ["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"] as const;

export async function ReplacedEquipment({ order }: { order: { id: string; no: string; customerId: string; status: string; lockedAt: Date | null; replacesEquipment: boolean | null } }) {
  const [u, t, me] = await Promise.all([getTranslations("ui"), getTranslations("common"), currentEmployee()]);
  const no = order.no, back = `/service-orders/${no}`;
  const mayEdit = hasRole(me, "MD", "SALES") && !order.lockedAt && !["CANCELLED", "CLOSED"].includes(order.status);
  const beforePo = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING"].includes(order.status);
  async function answer(f: FormData) { "use server"; await guarded(async () => { const me = await currentEmployee(); const v = String(f.get("replaces") ?? ""); if (v !== "yes" && v !== "no") throw new Error("REPLACE_UNANSWERED"); await setReplaces({ no, actorCode: me.code, replaces: v === "yes" }); return { ok: no, to: `${back}#replaced` }; }, back); }
  async function attach(f: FormData) { "use server"; await guarded(async () => { const me = await currentEmployee(); const code = String(f.get("assetCode") ?? "").trim(); if (!code) throw new Error("REPLACE_PICK_ONE"); await attachReplaced({ no, actorCode: me.code, lineNo: Number(f.get("lineNo")), assetCode: code }); return { ok: no, to: `${back}#replaced` }; }, back); }
  async function create(f: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee(); const s = (k: string) => String(f.get(k) ?? "").trim();
      const photo = f.get("photo"); const up = photo instanceof File && photo.size > 0 ? await saveUpload(photo, "np") : null;
      if (!s("serialNumber") && f.get("noSerial") !== "on") throw new Error("SERIAL_REQUIRED");
      await createAndAttach({ no, actorCode: me.code, lineNo: Number(f.get("lineNo")), type: s("type") || "VFD", serialNumber: s("serialNumber"), noSerial: f.get("noSerial") === "on", plantId: s("plantId") || undefined, location: s("location"), modelText: s("modelText"), nameplatePhoto: up?.url });
      return { ok: no, to: `${back}#replaced` };
    }, back);
  }
  async function detach(f: FormData) { "use server"; await guarded(async () => { const me = await currentEmployee(); await detachReplaced({ no, actorCode: me.code, id: String(f.get("id")) }); return { ok: no, to: `${back}#replaced` }; }, back); }

  const yes = order.replacesEquipment === true, unanswered = order.replacesEquipment == null;
  const data = yes ? await replacementsOf(order.id) : null;
  const done = !!data?.rows.some((r) => r.replacedAt);
  const [assets, plants] = yes && mayEdit && !done ? await Promise.all([
    prisma.asset.findMany({ where: { customerId: order.customerId, status: { not: "RETIRED" }, replacedIn: { none: { replacedAt: null } } }, orderBy: { code: "desc" }, take: 2000, select: { code: true, serialNumber: true, type: true, location: true, model: { select: { code: true } } } }),
    prisma.plant.findMany({ where: { customerId: order.customerId }, orderBy: { code: "asc" }, select: { id: true, code: true, name: true } }),
  ]) : [[], []];
  const mayAnswer = mayEdit && !done && (beforePo || hasRole(me, "MD"));
  return (
    <div id="replaced"><Card title={u("rpTitle")} accent={unanswered || !!data?.gaps.length}>
      {mayAnswer ? <form action={answer} className="flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
        <span className="font-semibold">{u("rpAsk")} *</span>
        <label className="flex items-center gap-2"><input type="radio" name="replaces" value="yes" required defaultChecked={yes} className="h-5 w-5" />{u("rpYes")}</label>
        <label className="flex items-center gap-2"><input type="radio" name="replaces" value="no" required defaultChecked={order.replacesEquipment === false} className="h-5 w-5" />{u("rpNo")}</label>
        <button className={`${btnGhost} !min-h-9 !px-3`}>{t("save")}</button>
      </form> : <p className="text-sm"><span className="font-semibold">{u("rpAsk")}</span> {unanswered ? "—" : u(yes ? "rpYes" : "rpNo")}</p>}
      {unanswered && beforePo && <p className="mt-2 text-sm text-[#B26A00]">{u("rpUnanswered")}</p>}
      {data && data.lines.length === 0 && <p className="mt-2 text-sm text-navy/70">{u("rpNoLines")}</p>}
      {data && data.gaps.length > 0 && <p className="mt-2 text-sm text-[#B26A00]" data-rp-gaps>{u("rpGaps", { lines: data.gaps.join("、") })}</p>}
      {data && <ul className="mt-3 space-y-3">{data.lines.map((l) => { const rows = data.rows.filter((r) => r.lineNo === l.lineNo), full = rows.length >= Math.max(1, Math.ceil(l.qty)); return (
        <li key={l.lineNo} className="rounded-lg border border-hair p-3 text-sm" data-rp-line={l.lineNo}>
          <div className="font-semibold">{l.lineNo}. <span className="font-normal">{l.description.slice(0, 120)}</span> <span className="whitespace-nowrap text-navy/60">× {l.qty} {l.unit}</span></div>
          {rows.map((r) => <div key={r.id} className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-navy/60">{u("rpOld")}</span><Link href={`/assets/${r.oldAsset.code}`} className="font-mono text-blue hover:underline">{r.oldAsset.code}</Link><span>S/N {r.oldAsset.serialNumber}</span>
            {r.replacedAt ? <><Tag>{u("rpReplaced")}</Tag><span className="text-navy/60">→ {u("rpNew")}</span>{r.newAsset && <Link href={`/assets/${r.newAsset.code}`} className="font-mono text-blue hover:underline">{r.newAsset.code}</Link>}<span className="font-mono text-navy/60">{r.deliveryNo}</span></>
              : mayEdit && (beforePo || hasRole(me, "MD")) ? <form action={detach}><input type="hidden" name="id" value={r.id} /><button className="text-xs text-navy/60 underline">{u("rpUnlink")}</button></form> : null}
          </div>)}
          {rows.length === 0 && <p className="mt-1 text-[#B26A00]">{u("rpNone")}</p>}
          {mayEdit && !done && !full && <div className="mt-2 space-y-2">
            <form action={attach} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="lineNo" value={l.lineNo} />
              <label className="min-w-0 flex-1 text-xs font-semibold">{u("rpPick")}<select name="assetCode" defaultValue="" className={inputCls}><option value="">—</option>{assets.map((a) => <option key={a.code} value={a.code}>{a.serialNumber} · {a.code} · {t(a.type)}{a.model ? ` · ${a.model.code}` : ""}{a.location ? ` · ${a.location}` : ""}</option>)}</select></label>
              <button className={`${btnPrimary} !min-h-10`}>{u("rpAttach")}</button>
            </form>
            <details><summary className="cursor-pointer text-sm text-blue">{u("rpCreate")}</summary>
              <form action={create} className="mt-2 grid gap-2 sm:grid-cols-2">
                <input type="hidden" name="lineNo" value={l.lineNo} />
                <label className="text-xs font-semibold">{t("type")}<select name="type" defaultValue="VFD" className={inputCls}>{TYPES.map((k) => <option key={k} value={k}>{t(k)}</option>)}</select></label>
                <label className="text-xs font-semibold">{u("rpModel")}<input name="modelText" placeholder="FR-CS84-295-60" className={inputCls} /></label>
                <label className="text-xs font-semibold">{u("rpSerial")}<input name="serialNumber" className={inputCls} /><span className="mt-1 flex items-center gap-2 font-normal"><input type="checkbox" name="noSerial" className="h-4 w-4" />{u("rpNoSerial")}</span></label>
                <label className="text-xs font-semibold">{u("rpPlant")}<select name="plantId" defaultValue="" className={inputCls}><option value="">—</option>{plants.map((p) => <option key={p.id} value={p.id}>{p.code} · {p.name}</option>)}</select></label>
                <label className="text-xs font-semibold">{u("rpLocation")}<input name="location" className={inputCls} /></label>
                <label className="text-xs font-semibold">{u("rpPhoto")}<input name="photo" type="file" accept="image/*" className={inputCls} /></label>
                <div className="sm:col-span-2"><button className={`${btnPrimary} !min-h-10`}>{u("rpCreateGo")}</button></div>
              </form>
            </details>
          </div>}
        </li>); })}</ul>}
      {yes && !done && <p className="mt-3 text-xs text-navy/65">{u("rpHow")}</p>}
    </Card></div>
  );
}
