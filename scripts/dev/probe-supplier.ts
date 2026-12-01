/**
 * 供应商档案 (朱总 2026-12-01, 采购在线上建档时发现的 12 个问题) against a real database: the file holds notes, LINE,
 * brands, the shop and its link and more than one contact; the currency follows the country; a wrong tax number or
 * e-mail is refused; the same company is not filed twice; a table goes in in bulk and comes out again; and a quote on
 * an inquiry opens the file of a supplier nobody typed. Invented suppliers only.
 *   npx tsx scripts/dev/probe-supplier.ts
 */
import { prisma } from "../../src/lib/db";
import { parseTable, thaiTaxIdFrom, type Contact } from "../../src/lib/supplier";
import { createSupplier, exportSuppliers, importSuppliers, saveSupplierNote, supplierForQuote, updateSupplier } from "../../src/server/purchasing";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`SUPPLIER FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const pur = await prisma.employee.findFirstOrThrow({ where: { role: "PURCHASING", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const fin = await prisma.employee.findFirstOrThrow({ where: { role: "FINANCE", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-7), tax = thaiTaxIdFrom(`01055${stamp}`);

  console.log("建档");
  const th = await createSupplier({ actorCode: pur.code, name: `Probe Bearing ${stamp} Co., Ltd.`, nameLocal: `บริษัท โพรบแบริ่ง ${stamp} จำกัด`, countryCode: "TH", taxId: tax.replace(/(\d)(\d{4})(\d{5})(\d{2})(\d)/, "$1-$2-$3-$4-$5"),
    contactName: "Khun A", phone: "02-000-0000", email: `Sales${stamp}@example.com; acc${stamp}@example.com`, lineId: `@probe${stamp}`, note: "月结 30 天\n下单发 LINE，不要打电话", brands: "SKF, NSK", products: "Bearings, seals",
    address: "99 Sample Rd", city: "Bang Na", province: "Bangkok", postalCode: "10260", contacts: [{ name: "Khun B", role: "Accounts", phone: "081-000-0000" }, {}] });
  const people = th.contacts as Contact[];
  assert(th.note?.includes("LINE") && th.lineId === `@probe${stamp}` && th.brands === "SKF, NSK" && th.city === "Bang Na" && th.postalCode === "10260", "备注、LINE、品牌、产品、地址分栏都存在档案上");
  assert(th.taxId === tax && th.branchCode === "00000" && th.currency === "THB" && th.leadTimeDays === null, "泰国供应商：税号去掉横线后通过校验，分支 00000，币种泰铢，交期不填就是空的（不是 0）");
  assert(th.email === `sales${stamp}@example.com` && people.length === 2 && people[0].name === "Khun B" && people[1].email === `acc${stamp}@example.com`, "一格里填了两个邮箱：第一个留在主邮箱，第二个成了一位联系人；空行不存");
  const cn = await createSupplier({ actorCode: pur.code, name: `示例密封件${stamp}有限公司`, countryCode: "CN", platform: "Taobao", website: `shop${stamp}.taobao.com`, leadTimeDays: 12 });
  const jp = await createSupplier({ actorCode: pur.code, name: `Probe Seiki ${stamp} K.K.`, countryCode: "Japan" });
  assert(cn.currency === "CNY" && jp.currency === "JPY" && jp.countryCode === "JP" && cn.website === `https://shop${stamp}.taobao.com` && cn.platform === "Taobao" && cn.leadTimeDays === 12, "中国供应商默认人民币、日本默认日元；淘宝店的平台和链接有地方填，链接补上 https");
  const usd = await createSupplier({ actorCode: pur.code, name: `Probe Export ${stamp} Ltd`, countryCode: "CN", currency: "USD" });
  assert(usd.currency === "USD", "自己选了币种的，按选的来");

  console.log("校验");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Tax ${stamp}`, countryCode: "TH", taxId: "0105556000001" }))) === "TAX_ID_NOT_THAI", "泰国税号校验位不对：拒绝");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Uscc ${stamp}`, countryCode: "CN", taxId: "91350100M000100Y44" }))) === "TAX_ID_NOT_USCC", "中国统一社会信用代码校验位不对：拒绝");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Mail ${stamp}`, email: "sales@example" }))) === "EMAIL_BAD" && (await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Mail2 ${stamp}`, contacts: [{ name: "X", email: "x at example.com" }] }))) === "EMAIL_BAD", "邮箱格式不对：拒绝（主邮箱和其他联系人都查）");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Link ${stamp}`, website: "taobao shop 123" }))) === "WEBSITE_BAD" && (await refused(() => createSupplier({ actorCode: pur.code, name: `Bad Country ${stamp}`, countryCode: "Atlantis" }))) === "COUNTRY_UNKNOWN", "链接不是网址、国家不认识：拒绝");
  assert((await refused(() => createSupplier({ actorCode: eng.code, name: `X ${stamp}` }))) === "NO_PERMISSION" && (await refused(() => saveSupplierNote({ code: th.code!, actorCode: fin.code, note: "x" }))) === "NO_PERMISSION", "工程师不能建档，财务不能改备注");

  console.log("查重");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `PROBE BEARING ${stamp} COMPANY LIMITED` }))) === "SUPPLIER_SAME_NAME", "同一家公司换个写法（大小写、Co., Ltd. / Company Limited）：拒绝，并说出已有的那一家");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Other spelling ${stamp}`, nameLocal: `โพรบแบริ่ง ${stamp}` }))) === "SUPPLIER_SAME_NAME", "泰文名相同也算同一家");
  assert((await refused(() => createSupplier({ actorCode: pur.code, name: `Third ${stamp}`, taxId: tax }))) === "SUPPLIER_EXISTS", "税号相同：拒绝");
  const twin = await createSupplier({ actorCode: pur.code, name: `Probe Bearing ${stamp} Ltd`, allowSameName: true });
  assert(twin.id !== th.id, "确认是另一家公司（勾了“仍然新建”）：可以建");

  console.log("修改");
  const up = await updateSupplier({ id: th.id, actorCode: pur.code, name: th.name, nameLocal: th.nameLocal ?? undefined, countryCode: "TH", taxId: tax, contactName: "Khun A", phone: "02-000-0000", email: `sales${stamp}@example.com`, note: "改成月结 45 天", contacts: [{ name: "Khun C", line: "@c" }] });
  assert(up.note === "改成月结 45 天" && up.lineId === null && (up.contacts as Contact[]).length === 1 && up.code === th.code && up.currency === "THB", "编辑：留空的栏清空，联系人按表单重写，编号和币种不变");
  const log = await prisma.auditLog.findFirst({ where: { action: "SUPPLIER_UPDATED", target: th.code! }, orderBy: { at: "desc" } });
  assert(log && (log.detail as { fields: string[] }).fields.includes("note") && !(log.detail as { fields: string[] }).fields.includes("name"), "改了哪些栏记在审计里");
  assert((await refused(() => updateSupplier({ id: twin.id, actorCode: pur.code, name: cn.name }))) === "SUPPLIER_SAME_NAME", "把一家改成另一家的名字：拒绝");
  await saveSupplierNote({ code: cn.code!, actorCode: pur.code, note: "只接受支付宝" });
  assert((await prisma.supplier.findUniqueOrThrow({ where: { id: cn.id } })).note === "只接受支付宝", "详情页上直接写备注");

  console.log("批量导入和导出");
  const table = ["名称\t国家\t税号\t联系人\t电话\t邮箱\tLINE\t品牌\t平台\t店铺链接\t备注\t颜色",
    `Probe Import A ${stamp} Co., Ltd.\tTH\t${thaiTaxIdFrom(`01077${stamp}`)}\tKhun D\t02-111-1111\td${stamp}@example.com\t@d\tOmron\t\t\t到付\t蓝`,
    `示例电子${stamp}\t中国\t\t\t\t\t\t\t1688\tshop${stamp}.1688.com\t起订 10 个\t`,
    `Probe Bearing ${stamp} Company Limited\tTH\t\t\t\t\t\t\t\t\t\t`,
    `Probe Import A ${stamp} Co Ltd\tTH\t\t\t\t\t\t\t\t\t\t`,
    `Probe Import Bad ${stamp}\tTH\t0105556000001\t\t\tnot-an-email\t\t\t\t\t\t`,
    `\tTH\t\tNobody\t\t\t\t\t\t\t\t`].join("\n");
  const before = await prisma.supplier.count();
  const look = await importSuppliers({ actorCode: pur.code, text: table });
  assert(look.rows.map((r) => r.status).join(",") === "new,new,exists,twice,problem,problem" && look.unknown.join() === "颜色" && (await prisma.supplier.count()) === before, "先看一遍：两家可以导入，一家名录里已有，一家表里重复，两行有问题，一列不认识 — 什么都没写");
  assert(look.rows[2].code === th.code && look.rows[4].problem?.startsWith("TAX_ID_NOT_THAI") && look.rows[5].problem === "NAME_MISSING", "已有的说出编号，有问题的说出问题");
  const done = await importSuppliers({ actorCode: pur.code, text: table, commit: true });
  const a = await prisma.supplier.findFirstOrThrow({ where: { name: `Probe Import A ${stamp} Co., Ltd.` } }), b = await prisma.supplier.findFirstOrThrow({ where: { name: `示例电子${stamp}` } });
  assert(done.rows.filter((r) => r.status === "created").length === 2 && (await prisma.supplier.count()) === before + 2 && a.lineId === "@d" && a.note === "到付" && b.countryCode === "CN" && b.currency === "CNY" && b.platform === "1688" && b.website === `https://shop${stamp}.1688.com`, "导入：建了两家，各栏都进了档案，中国的那家是人民币");
  assert((await importSuppliers({ actorCode: pur.code, text: table, commit: true })).rows.every((r) => r.status !== "created"), "同一张表再导一次：不会重复建");
  assert((await refused(() => importSuppliers({ actorCode: eng.code, text: table }))) === "NO_PERMISSION" && (await refused(() => importSuppliers({ actorCode: pur.code, text: "名称\n" }))) === "IMPORT_EMPTY", "工程师不能导入；空表说空表");
  const csv = parseTable(await exportSuppliers(fin.code));
  const row = csv.find((r) => r[0] === a.code)!;
  assert(csv[0][0] === "code" && csv[0].includes("note") && row[csv[0].indexOf("lineId")] === "@d" && row[csv[0].indexOf("note")] === "到付" && csv.find((r) => r[0] === th.code)![csv[0].indexOf("contacts")].includes("Khun C"), "导出：一行一家，备注、LINE、其他联系人都在；财务也能导出");
  assert((await importSuppliers({ actorCode: pur.code, text: await exportSuppliers(pur.code) })).rows.every((r) => r.status === "exists" || r.status === "twice"), "导出的文件原样导回去：全部认出是已有的");

  console.log("从询价单带进来");
  const q1 = await supplierForQuote({ actorCode: pur.code, name: `PROBE IMPORT A ${stamp} CO.,LTD.` });
  const q2 = await supplierForQuote({ actorCode: pur.code, name: "Something else entirely", taxId: tax });
  assert(!q1.created && q1.supplier.id === a.id && !q2.created && q2.supplier.id === th.id, "报价单上的供应商已在名录里（按名称，或按税号）：用已有的，不新建");
  const newTax = thaiTaxIdFrom(`01088${stamp}`);
  const q3 = await supplierForQuote({ actorCode: pur.code, name: `Probe Quote Vendor ${stamp} Co., Ltd.`, taxId: newTax, currency: "THB", inquiryNo: "PRTH-PROBE" });
  const q4 = await supplierForQuote({ actorCode: pur.code, name: `示例报价商${stamp}`, currency: "CNY" });
  assert(q3.created && q3.supplier.code?.startsWith("S") && q3.supplier.taxId === newTax && q3.supplier.countryCode === "TH" && q3.supplier.note === "← PRTH-PROBE" && q4.created && q4.supplier.countryCode === "CN" && q4.supplier.currency === "CNY", "名录里没有的：随报价一起建档（有编号、税号，备注写明来自哪张询价单；人民币报价的记为中国供应商）");
  console.log("SUPPLIER PASSED");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
