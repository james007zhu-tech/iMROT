import { getTranslations } from "next-intl/server";
import { LedgerImport } from "@/components/LedgerImport";
import { Card, PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";

/** 帐目明细 · 导入: what finance kept in Excel while the book was missing (2026-11-20 →) comes in at once, in the old sheet's columns. */
export default async function ImportLedger() {
  const [t, c] = await Promise.all([getTranslations("ledger"), getTranslations("nav")]);
  const example = "日期\t收支类型\t收支账户\t类别\t子类别\t孙类别\t金额\t对方单位\t明细\t发票/凭证号码\t经办人\t是否需要报销\t备注\n2026-12-01\t支出-泰铢\t开泰银行\t财务费用\t银行手续费\t\t35\tKBank\t转账手续费\t\tTukta\t非报销\t";
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/finance", label: c("ledger") }} title={t("import")} />
      <Card><LedgerImport example={example} /></Card>
    </div>
  );
}
