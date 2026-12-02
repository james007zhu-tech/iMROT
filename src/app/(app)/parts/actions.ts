"use server";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { setPartBin } from "@/server/scm";

/** 库位 written where the part is shown — the list (walking the shelves) or the part's own page. */
export async function setBinAction(sku: string, back: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await setPartBin({ sku, actorCode: me.code, binLocation: String(f.get("binLocation") ?? "") }); }, back.startsWith("/parts") ? back : "/parts");
}
