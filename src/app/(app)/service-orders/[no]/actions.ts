"use server";
/** Server actions of the order page that are bound to the order number only (rule 19: no closures over translators). */
import { assertOrderAccess } from "@/server/scope";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { setRepairMode } from "@/server/repair-mode";
import { undoDecline } from "@/server/decline";
import { advanceServiceOrder } from "@/server/slm";

/** 客户拒绝报价 undone: the customer changed their mind before a DNTH or TITH went out (2026-11-09). */
export async function undoDeclineAction(no: string) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    await undoDecline({ no, actorCode: me.code });
    return { ok: no, to: `/service-orders/${no}` };
  }, `/service-orders/${no}`);
}

/** Close a declined order once the machine is back and the fee is invoiced or waived. */
export async function closeDeclinedAction(no: string) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    await advanceServiceOrder(no, "CLOSED", me.code);
    return { ok: no, to: `/service-orders/${no}` };
  }, `/service-orders/${no}`);
}

/** 国际贸易 出口单证: upload the packing list, B/L, export entry or proof of delivery onto the order. */
export async function exportDocAction(no: string, kind: string, f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const { saveUpload } = await import("@/lib/uploads");
    const { addExportDocs } = await import("@/server/export");
    const files = [];
    for (const x of f.getAll("files")) if (x instanceof File && x.size > 0) files.push({ ...(await saveUpload(x, "export")), name: x.name });
    await addExportDocs({ no, actorCode: me.code, kind, files });
    return { ok: `${files.length}`, to: `/service-orders/${no}#export-docs` };
  }, `/service-orders/${no}`);
}

/** 谁来修 (朱总 2026-12-16): confirm the mode the system filled in, or change 维修 ↔ 合作维修 on this same order, with a reason. */
export async function setModeAction(no: string, f: FormData) {
  const back = String(f.get("back") ?? "") === "quote" ? `/service-orders/${no}/quote` : `/service-orders/${no}`;
  await guarded(async () => {
    const me = await currentEmployee(); await assertOrderAccess(me, no);
    const mode = String(f.get("mode") ?? "");
    if (mode !== "REPAIR" && mode !== "PARTNER_REPAIR") throw new Error("MODE_REQUIRED");
    const r = await setRepairMode({ no, actorCode: me.code, mode, reason: String(f.get("reason") ?? "") });
    return { ok: r.changed ? "modeChanged" : "modeConfirmed", to: back };
  }, back);
}
