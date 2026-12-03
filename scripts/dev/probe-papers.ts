/**
 * 客户的三份文件、设备的三类照片 (朱总 2026-12-03) against a real database: papers and photos are added to their place,
 * moved when they stand in the wrong one, never lost, and only by who may.
 *   BUSINESS_CLOSURE=on PROBE_DAYS_AHEAD=<n> npx tsx scripts/dev/probe-papers.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { addAssetPhotos, assetShots, moveAssetPhoto } from "../../src/server/asset-first";
import { addCustomerFiles, createCustomer, moveCustomerFile } from "../../src/server/crm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PAPERS FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const fin = await prisma.employee.findFirst({ where: { role: "FINANCE", active: true } });
  const buyer = await prisma.employee.findFirst({ where: { role: "PURCHASING", active: true } });
  const entity = await prisma.legalEntity.findFirstOrThrow({ orderBy: { createdAt: "asc" } });
  const stamp = Date.now().toString().slice(-7), u = (n: string) => `/api/uploads/probe-${stamp}-${n}`;

  console.log("客户的三份文件");
  const c = await createCustomer({ actorCode: md.code, entityCode: entity.code, overseas: true, taxId: `OV${stamp}`, branchCode: "00000", nameLocal: `Probe Papers ${stamp}`, name: `Probe Papers ${stamp} Co., Ltd.`, defaultCurrency: "THB", paymentTermDays: 30, monthlyStatement: false,
    files: [{ name: "dbd.pdf", url: u("dbd.pdf"), kind: "DBD" }, { name: "pp20.jpg", url: u("pp20.jpg"), kind: "DBD" }], plants: [{ code: "P1", name: "Main" }], contacts: [] });
  let files = (await prisma.customer.findUniqueOrThrow({ where: { code: c.code } })).files as { url: string; kind: string }[];
  assert(files.length === 2, "新建客户时交来的原件存在客户名下");
  await moveCustomerFile({ code: c.code, actorCode: md.code, url: u("pp20.jpg"), kind: "PP20" });
  await addCustomerFiles({ code: c.code, actorCode: md.code, kind: "BANK_BOOK", files: [{ name: "book.jpg", url: u("book.jpg") }] });
  files = (await prisma.customer.findUniqueOrThrow({ where: { code: c.code } })).files as { url: string; kind: string }[];
  assert(files.map((f) => f.kind).join() === "DBD,PP20,BANK_BOOK", "放错类的改到 ภ.พ.20；后补的银行存折首页放进自己的位置；原来的两份都还在");
  assert((await refused(() => addCustomerFiles({ code: c.code, actorCode: md.code, kind: "BANK_BOOK", files: [{ name: "book.jpg", url: u("book.jpg") }] }))) === "PAPER_NEEDS_FILE" && (await refused(() => addCustomerFiles({ code: c.code, actorCode: md.code, kind: "BANK_BOOK", files: [{ name: "x", url: "https://elsewhere.example/x.pdf" }] }))) === "PAPER_NEEDS_FILE", "同一个文件不存两次；外面的地址不收");
  assert((await refused(() => addCustomerFiles({ code: c.code, actorCode: md.code, kind: "SECRET", files: [{ name: "a", url: u("a.pdf") }] }))) === "PAPER_KIND", "只有这几类");
  for (const who of [fin, buyer]) if (who) assert((await refused(() => addCustomerFiles({ code: c.code, actorCode: who.code, kind: "OTHER", files: [{ name: "a", url: u(`a-${who.role}.pdf`) }] }))) === "NO_PERMISSION", `${who.role} 不改客户资料`);
  assert((await prisma.auditLog.count({ where: { target: c.code, action: { in: ["CUSTOMER_FILE_ADD", "CUSTOMER_FILE_MOVE"] } } })) === 2, "加和改都有记录");

  console.log("设备的三类照片");
  const a = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PP${stamp}`, customerId: c.id, nameplatePhoto: u("plate.jpg"), configuration: { photos: [{ url: u("plate.jpg"), kind: "NAMEPLATE", name: "plate.jpg" }, { url: u("whole.jpg"), kind: "OVERVIEW", name: "whole.jpg" }] } });
  let shots = assetShots(await prisma.asset.findUniqueOrThrow({ where: { code: a.code } }));
  assert(shots.length === 2 && shots.filter((s) => s.kind === "NAMEPLATE").length === 1, "新建设备时的铭牌照和整体照都算档案里的照片，同一张不重复");
  await addAssetPhotos({ assetCode: a.code, actorCode: md.code, kind: "LOCATION", files: [{ name: "cabinet.jpg", url: u("cabinet.jpg") }, { name: "line.jpg", url: u("line.jpg") }] });
  await moveAssetPhoto({ assetCode: a.code, actorCode: md.code, url: u("line.jpg"), kind: "OTHER" });
  const now = await prisma.asset.findUniqueOrThrow({ where: { code: a.code } });
  shots = assetShots(now);
  const kinds = (k: string) => shots.filter((s) => s.kind === k).length;
  assert(shots.length === 4 && kinds("NAMEPLATE") === 1 && kinds("OVERVIEW") === 1 && kinds("LOCATION") === 1 && kinds("OTHER") === 1 && now.nameplatePhoto === u("plate.jpg"), "加了两张位置照，一张改到「其他」；铭牌、整体原样");
  const bare = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `PQ${stamp}`, customerId: c.id });
  await addAssetPhotos({ assetCode: bare.code, actorCode: md.code, kind: "NAMEPLATE", files: [{ name: "p.jpg", url: u("p2.jpg") }] });
  assert((await prisma.asset.findUniqueOrThrow({ where: { code: bare.code } })).nameplatePhoto === u("p2.jpg"), "档案里没有铭牌照的，补的第一张就是它的铭牌照");
  for (const who of [fin, buyer]) if (who) assert((await refused(() => addAssetPhotos({ assetCode: a.code, actorCode: who.code, kind: "OTHER", files: [{ name: "a", url: u(`s-${who.role}.jpg`) }] }))) === "NO_PERMISSION", `${who.role} 不改设备档案`);
  console.log("PAPERS PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
