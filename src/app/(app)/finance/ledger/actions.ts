"use server";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { bookEntry, correctEntry, patchEntry, reviewEntry, voidEntry, type LedgerInput } from "@/server/ledger";

const str = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };
const files = (f: FormData, ...keys: string[]) => keys.flatMap((k) => { try { return JSON.parse(String(f.get(k) || "[]")) as { name: string; url: string }[]; } catch { return []; } }).map(({ name, url }) => ({ name, url }));
function input(f: FormData): LedgerInput {
  return {
    day: String(f.get("day") ?? ""), direction: f.get("direction") === "IN" ? "IN" : "OUT", account: String(f.get("account") ?? ""), currency: (str(f, "currency") ?? "THB") as "THB",
    amount: Number(String(f.get("amount") ?? "").replace(/,/g, "")), category: String(f.get("category") ?? "") as LedgerInput["category"], sub: str(f, "sub"), item: str(f, "item"), payee: str(f, "payee"),
    detail: str(f, "detail"), voucherNo: str(f, "voucherNo"), handledBy: str(f, "handledBy"), reimburse: (str(f, "reimburse") ?? "NO") as "NO", note: str(f, "note"), attachments: files(f, "attachments", "media"),
  };
}

export async function bookAction(f: FormData) {
  await guarded(async () => {
    const me = await currentEmployee();
    const e = await bookEntry({ ...input(f), actorCode: me.code, notDuplicate: f.get("notDuplicate") === "1" });
    const again = f.get("again") === "1";
    return { ok: `${e.day.toISOString().slice(0, 10)} · ${e.direction === "IN" ? "+" : "−"}${e.currency} ${Number(e.amount).toFixed(2)}`, to: again ? "/finance/ledger/new" : `/finance?m=${e.day.toISOString().slice(0, 7)}` };
  }, "/finance/ledger/new");
}
export async function correctAction(id: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await correctEntry({ ...input(f), id, actorCode: me.code, notDuplicate: f.get("notDuplicate") === "1" }); }, `/finance/ledger/${id}`);
}
export async function reviewAction(id: string) {
  await guarded(async () => { const me = await currentEmployee(); await reviewEntry({ id, actorCode: me.code }); }, `/finance/ledger/${id}`);
}
export async function voidAction(id: string, f: FormData) {
  await guarded(async () => { const me = await currentEmployee(); await voidEntry({ id, actorCode: me.code, reason: String(f.get("reason") ?? "") }); }, `/finance/ledger/${id}`);
}

/** 编辑报销状态 on the list itself (财务反馈 2026-12-20): one line's 是否报销, changed where it is read; kept in the line's history. */
export async function setReimburseAction(id: string, back: string, f: FormData) {
  const to = back.startsWith("/finance") ? back : "/finance";
  await guarded(async () => { const me = await currentEmployee(); await patchEntry({ id, actorCode: me.code, reimburse: String(f.get("reimburse") ?? "NO") }); return { ok: "saved", to }; }, to);
}
