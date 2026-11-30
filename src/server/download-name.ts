/**
 * 下载文件命名 (朱总 2026-11-29): 表单名_客户简称（英文）_设备/项目简称. This file looks up the two parts after the number.
 *   客户简称 — the customer's 英文简称 (Customer.shortName), else made from the English name, else the CTH number.
 *   设备/项目简称 — the machine's series (G120C; "G120C+2" for three machines), the project's name, or the first item of
 *   an order without a machine (trade, consulting). A statement carries its month.
 * 询价不得带任何客户信息: a PRTH / POTH is named after the supplier and its own first item, a stock paper after its item —
 * the customer never appears in the name of a paper purchasing or a supplier handles.
 */
import { prisma } from "@/lib/db";
import { firstPlus, shortName } from "@/lib/report-name";

type Parts = { type: string; party: string; subject: string };
const typeOf = (no: string) => no.replace(/^TEST-/, "").slice(0, 2);
const cut = (s: string | null | undefined, n = 24) => (s ?? "").trim().slice(0, n);
const customerShort = (c: { shortName: string | null; name: string; code: string } | null | undefined) => (c ? c.shortName?.trim() || shortName(c.name) || c.code : "");
const seriesOf = (a: { model: { code: string; series: { code: string } | null } | null } | null | undefined) => a?.model?.series?.code || a?.model?.code || "";
const assetSel = { select: { model: { select: { code: true, series: { select: { code: true } } } } } } as const;
const lineItem = (l: { partSku?: string; sku?: string; vendorPartNo?: string; description?: string }) => l.partSku || l.sku || l.vendorPartNo || cut(l.description);

/** Which reports of a number are "the form itself": every other report of the same number adds its name (QTTH: 06, 12, 13 …). */
export const isMainReport = (type: string, template: string | null | undefined): boolean => !template || !["QT", "PF"].includes(type) || ["04", "30", "35", "35A"].includes(template);

export async function downloadParts(no: string, opts?: { supplierId?: string }): Promise<Parts> {
  const type = typeOf(no);
  try {
    if (type === "PR") {
      const [pr, sup] = await Promise.all([prisma.purchaseInquiry.findUnique({ where: { no }, select: { lines: true } }), opts?.supplierId ? prisma.supplier.findUnique({ where: { id: opts.supplierId }, select: { name: true, code: true } }) : null]);
      return { type, party: sup ? shortName(sup.name) || sup.code || "" : "", subject: firstPlus(((pr?.lines as Parameters<typeof lineItem>[0][] | null) ?? []).map(lineItem)) };
    }
    if (type === "PO") {
      const po = await prisma.purchaseOrder.findUnique({ where: { no }, select: { lines: true, supplier: { select: { name: true, code: true } } } });
      return { type, party: po ? shortName(po.supplier.name) || po.supplier.code || "" : "", subject: firstPlus(((po?.lines as Parameters<typeof lineItem>[0][] | null) ?? []).map(lineItem)) };
    }
    if (type === "IB" || type === "OB") {
      const ms = await prisma.stockMovement.findMany({ where: { no }, select: { part: { select: { sku: true } }, asset: assetSel }, orderBy: { id: "asc" } });
      return { type, party: "", subject: firstPlus(ms.map((m) => m.part?.sku || seriesOf(m.asset))) };
    }
    if (type === "BL") {
      const bl = await prisma.monthlyStatement.findUnique({ where: { no }, select: { period: true, customerId: true } });
      const c = bl ? await prisma.customer.findUnique({ where: { id: bl.customerId }, select: { shortName: true, name: true, code: true } }) : null;
      return { type, party: customerShort(c), subject: bl?.period ?? "" };
    }
    const doc = await prisma.document.findUnique({ where: { no }, select: { customer: { select: { shortName: true, name: true, code: true } }, serviceOrder: { select: {
      mode: true, project: true, requestLines: true, customer: { select: { shortName: true, name: true, code: true } },
      assets: { orderBy: { isPrimary: "desc" }, select: { asset: assetSel } }, lines: { orderBy: { lineNo: "asc" }, take: 1, select: { description: true } } } } } });
    const o = doc?.serviceOrder;
    const party = customerShort(doc?.customer ?? o?.customer);
    // a report about one machine is named after that machine, not after the first one on the order
    const own = type === "IN" ? (await prisma.inspection.findUnique({ where: { no }, select: { asset: assetSel } }))?.asset
      : type === "RP" || type === "PM" ? (await prisma.repairJob.findUnique({ where: { no }, select: { asset: assetSel } }))?.asset : null;
    const subject = own ? seriesOf(own)
      : o?.mode === "AUTOMATION_PROJECT" ? cut((o.project as { name?: string } | null)?.name)
      : o?.assets.length ? firstPlus(o.assets.map((x) => seriesOf(x.asset)))
      : cut(o?.lines[0]?.description ?? ((o?.requestLines as { description?: string }[] | null) ?? [])[0]?.description);
    return { type, party, subject };
  } catch { return { type, party: "", subject: "" }; } // a name is never worth a failed download
}
