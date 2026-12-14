import { getTranslations } from "next-intl/server";
import { LEDGER_CATEGORIES, REIMBURSE } from "@/lib/ledger";
import { MediaBox } from "@/components/MediaBox";
import { AccountCurrency } from "@/components/AccountCurrency";
import { Field, Grid, btnPrimary, inputCls } from "@/components/ui";

export type LedgerValues = { day: string; direction: string; account: string; currency: string; amount: string; category: string; sub: string; item: string; payee: string; detail: string; voucherNo: string; handledBy: string; reimburse: string; note: string };

/**
 * 记一笔 / 改一笔 — the columns of the old 明细账. What was typed before shows as suggestions (子类别 by category, 对方单位,
 * 经办人). When the save is refused as a possible duplicate, the box "这是另一笔" appears; ticking it says the person has
 * looked and it is another movement.
 */
export async function LedgerForm({ id, action, values, accounts, hints, dupOf, again }: {
  id: string; action: (f: FormData) => Promise<void>; values: LedgerValues; accounts: { id: string; label: string }[];
  hints: { subs: Record<string, string[]>; payees: string[]; hands: string[] }; dupOf?: string; again?: boolean;
}) {
  const t = await getTranslations("ledger");
  const subs = [...new Set(Object.values(hints.subs).flat())];
  return (
    <form id={id} action={action} className="space-y-3" autoComplete="off">
      <Grid cols={3}>
        <Field label={t("day")} required><input name="day" type="date" required defaultValue={values.day} className={inputCls} /></Field>
        <Field label={t("direction")} required><select name="direction" defaultValue={values.direction === "IN" ? "IN" : "OUT"} className={inputCls}><option value="OUT">{t("out")}</option><option value="IN">{t("in")}</option></select></Field>
        <Field label={t("account")} required><select name="account" required defaultValue={values.account} className={inputCls}><option value="" disabled>—</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}</select></Field>
        <Field label={t("amount")} required><input name="amount" required inputMode="decimal" pattern="[0-9,]+(\.[0-9]{1,2})?" defaultValue={values.amount} className={`${inputCls} tabular-nums`} /></Field>
        <Field label={t("currency")}><select name="currency" defaultValue={values.currency || "THB"} className={inputCls}>{["THB", "CNY", "USD", "EUR", "JPY"].map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label={t("reimburse")}><select name="reimburse" defaultValue={values.reimburse || "NO"} className={inputCls}>{REIMBURSE.map((r) => <option key={r} value={r}>{t(`reimburse_${r}`)}</option>)}</select></Field>
        <Field label={t("category")} required><select name="category" required defaultValue={values.category} className={inputCls}><option value="" disabled>—</option>{LEDGER_CATEGORIES.map((c) => <option key={c} value={c}>{t.has(`cat_${c}`) ? t(`cat_${c}`) : c}</option>)}</select></Field>
        <Field label={t("sub")}><input name="sub" list="ledger-subs" defaultValue={values.sub} className={inputCls} /></Field>
        <Field label={t("item")}><input name="item" defaultValue={values.item} className={inputCls} /></Field>
      </Grid>
      <Grid cols={3}>
        <Field label={t("payee")}><input name="payee" list="ledger-payees" defaultValue={values.payee} className={inputCls} /></Field>
        <Field label={t("voucher")}><input name="voucherNo" defaultValue={values.voucherNo} className={`${inputCls} font-mono`} /></Field>
        <Field label={t("handledBy")}><input name="handledBy" list="ledger-hands" defaultValue={values.handledBy} className={inputCls} /></Field>
      </Grid>
      <Field label={t("detail")}><input name="detail" defaultValue={values.detail} placeholder={t("detailPh")} className={inputCls} /></Field>
      <Field label={t("note")}><input name="note" defaultValue={values.note} className={inputCls} /></Field>
      <MediaBox name="media" title={t("files")} hint={t("filesHint")} prefix="ledger" />
      <AccountCurrency formId={id} />
      <datalist id="ledger-subs">{subs.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="ledger-payees">{hints.payees.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="ledger-hands">{hints.hands.map((s) => <option key={s} value={s} />)}</datalist>
      {dupOf && <label data-dup className="flex items-start gap-2 rounded-lg border border-alert bg-alert/10 p-2 text-sm text-alert-ink"><input type="checkbox" name="notDuplicate" value="1" className="mt-0.5" /> {t("notDuplicate", { of: dupOf })}</label>}
      <div className="flex flex-wrap items-center justify-end gap-3">
        {again && <label className="flex items-center gap-1.5 text-sm text-navy/80"><input type="checkbox" name="again" value="1" /> {t("again")}</label>}
        <button className={btnPrimary}>{t("save")}</button>
      </div>
    </form>
  );
}
