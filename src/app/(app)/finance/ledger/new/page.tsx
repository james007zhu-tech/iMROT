import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { payAccounts } from "@/server/pay";
import { ledgerHints } from "@/server/ledger";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { LedgerForm } from "@/components/LedgerForm";
import { Card, PageHeader } from "@/components/ui";
import { bookAction } from "../actions";

export const dynamic = "force-dynamic";

/** 记一笔: hand in the bank slip or the receipt and the line fills itself; the person checks, picks the category, saves. */
export default async function NewLine({ searchParams }: { searchParams: Promise<{ error?: string; ok?: string }> }) {
  const { error, ok } = await searchParams;
  const [me, t, c] = await Promise.all([currentEmployee(), getTranslations("ledger"), getTranslations("nav")]);
  const [accounts, hints] = await Promise.all([payAccounts(me.entityId), ledgerHints(me.entityId).catch((e) => { console.error("[ledger] hints", e); return { subs: {}, payees: [], hands: [] }; })]);
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const dupOf = error?.startsWith("LEDGER_MAYBE_DUPLICATE:") ? error.split(":").slice(1).join(":") : undefined;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/finance", label: c("ledger") }} title={t("new")} />
      <Flash ok={ok} error={error} />
      <UploadRecognize kind="ledger" formId="lf" title={t("upTitle")} hint={t("upHint")} />
      <Card>
        <LedgerForm id="lf" action={bookAction} accounts={accounts} hints={hints} dupOf={dupOf} again
          values={{ day: today, direction: "OUT", account: "", currency: "THB", amount: "", category: "", sub: "", item: "", payee: "", detail: "", voucherNo: "", handledBy: me.nameLocal || me.name, reimburse: "NO", note: "" }} />
      </Card>
    </div>
  );
}
