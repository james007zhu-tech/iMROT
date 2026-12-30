/**
 * 客户 PO 留痕 (朱总 2026-12-30): on the order's 确认订单 page. The PO is put on file — number, original, delivery date —
 * whether or not the order may start yet, and what still stands between it and the work is said in plain words. On a
 * confirmed order the same card adds the formal PO (补录). It starts nothing and passes no gate (src/server/po-record.ts).
 */
import { getTranslations } from "next-intl/server";
import { localIso } from "@/lib/dates";
import { saveUpload } from "@/lib/uploads";
import { guarded } from "@/lib/action-result";
import { can } from "@/lib/caps";
import { currentEmployee } from "@/server/auth";
import { poOnFile, recordCustomerPo } from "@/server/po-record";
import { Card, Field, Grid, btnBlue, inputCls } from "./ui";

export async function PoRecord({ no }: { no: string }) {
  const [po, u, me] = await Promise.all([poOnFile(no), getTranslations("ui"), currentEmployee()]);
  if (!po || ["CLOSED", "CANCELLED"].includes(po.status)) return null;
  const may = can.confirmPo(me);
  // before the yes: the card matters when a PO is on file or something blocks the start; after it: for the 补录
  if (!po.confirmed && !po.blockedBy.length && !po.receivedAt) return null;
  async function record(f: FormData) {
    "use server";
    await guarded(async () => {
      const files: { name: string; url: string }[] = [];
      for (const x of f.getAll("po")) if (x instanceof File && x.size > 0) { const s = await saveUpload(x); files.push({ name: x.name, url: s.url }); }
      const r = await recordCustomerPo({ no, actorCode: (await currentEmployee()).code, customerRef: String(f.get("customerRef") ?? "") || undefined, dueOn: String(f.get("dueOn") ?? "") || undefined, attachments: files });
      return r.recorded === "SUPPLEMENTED" ? "poSupplemented" : "poOnFile";
    }, `/service-orders/${no}/confirm`);
  }
  const block = (b: string) => { const [k, lines] = b.split(":"); return u.has(`pb_${k}`) ? u(`pb_${k}`, { lines: lines ?? "" }) : b; };
  return (
    <Card title={u("poFileTitle")} accent={!po.confirmed}>
      <p className="text-sm text-navy/80">{u(po.confirmed ? "poFileSupSay" : "poFileSay")}</p>
      {po.receivedAt && <p data-po-on-file className="mt-2 text-sm"><span className="font-semibold text-navy">{u("poFileOn")}</span> · <span className="font-mono">{po.customerRef ?? "—"}</span> · {u("poFileAt", { at: localIso(po.receivedAt)?.slice(0, 16).replace("T", " ") ?? "" })}{po.dueOn ? ` · ${u("poFileDueOn", { due: localIso(po.dueOn)?.slice(0, 10) ?? "" })}` : ""}
        {po.files.map((a) => <a key={a.url} href={a.url} target="_blank" rel="noreferrer" className="ml-2 text-blue underline-offset-2 hover:underline">{a.name}</a>)}</p>}
      {po.blockedBy.length > 0 && <div data-po-blocks className="mt-2 text-sm"><span className="font-semibold text-fault">{u("poFileBlocks")}</span><ul className="mt-1 list-disc pl-5 text-navy/85">{po.blockedBy.map((b) => <li key={b}>{block(b)}</li>)}</ul></div>}
      {may && <form action={record} data-nodraft className="mt-3">
        <Grid>
          <Field label={u("poFileNo")}><input name="customerRef" defaultValue={po.customerRef ?? ""} className={`${inputCls} font-mono`} /></Field>
          <Field label={u("poFileDue")}><input name="dueOn" type="date" defaultValue={po.dueOn ? localIso(po.dueOn)?.slice(0, 10) : ""} className={inputCls} /></Field>
          <Field label={u("poFileFile")}><input name="po" type="file" multiple accept="application/pdf,image/*" className="text-sm" /></Field>
        </Grid>
        <button data-po-record className={`${btnBlue} mt-3`}>{u(po.confirmed ? "poFileSupGo" : "poFileGo")}</button>
      </form>}
    </Card>
  );
}
