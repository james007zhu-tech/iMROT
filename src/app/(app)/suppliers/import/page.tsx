import { getTranslations } from "next-intl/server";
import { COLUMNS } from "@/lib/supplier";
import { SupplierImport } from "@/components/SupplierImport";
import { PageHeader } from "@/components/ui";

export const dynamic = "force-dynamic";

/** 批量导入供应商: paste or pick a table, look, import. The headings it reads are shown, so nobody has to guess them. */
export default async function ImportSuppliers() {
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/suppliers", label: u("suppliers") }} title={u("supImportTitle")} />
      <p className="text-sm text-navy/80">{u("supImportHint")}</p>
      <p className="break-words font-mono text-xs text-navy/60">{COLUMNS.join(", ")}</p>
      <SupplierImport labels={{ paste: u("supImportPaste"), file: u("supImportFile"), preview: u("supImportPreview"), commit: u.raw("supImportCommit") as string, done: u.raw("supImportDone") as string, unknown: u.raw("supImportUnknown") as string, line: u("supImportLine"), name: t("name"), result: u("supImportResult"), st: { new: u("supSt_new"), exists: u("supSt_exists"), twice: u("supSt_twice"), problem: u("supSt_problem"), created: u("supSt_created") }, open: u("suppliers") }} />
    </div>
  );
}
