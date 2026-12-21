/**
 * add_machine_photos (硅基员工反馈 2026-12-21 15:49): a partner-repair route held for photos; the bot puts them on.
 *   set -a && . ./.env && set +a && BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-machine-photos.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { receiveEquipment } from "../../src/server/slm-docs";
import { createEmployee } from "../../src/server/opd";
import { setRoutingRule } from "../../src/server/intake-route";
import { callTool } from "../../src/server/agent-api";
import { assetShots } from "../../src/server/asset-first";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`MACHINE-PHOTOS FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message.split(":")[0]);
const stamp = String(Date.now()).slice(-6);
const file = (n: string, ext = "jpg") => ({ name: `${n}.${ext}`, url: `/api/uploads/a-probe-${n}-${stamp}.${ext}` });

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const th = await prisma.legalEntity.findUniqueOrThrow({ where: { countryCode: "TH" } });
  const bot = (n: string) => createEmployee({ actorCode: md.code, entityCode: th.code, name: `TEST Probe KAM ${n} ${stamp}`, role: "SALES", kind: "SILICON" } as Parameters<typeof createEmployee>[0]);
  const A = await bot("MP-A"), B = await bot("MP-B");
  const who = (e: { id: string; code: string; name: string }) => ({ id: e.id, code: e.code, name: e.name, role: "SALES", extraRoles: [], position: null, keyId: "probe" });
  const call = (e: typeof A, name: string, input: Record<string, unknown>) => callTool(who(e) as never, name, input) as Promise<{ result: { ok: boolean; summary: string; href: string } }>;
  const partner = await prisma.supplier.create({ data: { code: `STHP${stamp}`, name: `Probe Photos ${stamp} Co., Ltd.`, isPartner: true, capabilities: ["MOTOR"], currency: "THB" } as never });
  const before = await prisma.repairRoutingRule.findMany();
  await setRoutingRule({ actorCode: md.code, assetType: "MOTOR", mode: "PARTNER", supplierId: partner.id });
  try {
    const c = await createCustomerAtIntake({ actorCode: md.code, name: `Probe MachinePhotos ${stamp} Customer Co., Ltd.` });
    await prisma.customer.update({ where: { id: c.id }, data: { salesId: md.id, siliconId: A.id } });
    const m1 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MP${stamp}-1`, customerId: c.id });
    const m2 = await onboardAsset({ createdByEmployeeCode: md.code, type: "MOTOR", serialNumber: `MP${stamp}-2`, customerId: c.id });
    const ev = await receiveEquipment({ actorCode: md.code, items: [{ assetCode: m1.code, fault: "noise", accessories: "fan cover × 1" }, { assetCode: m2.code, fault: "burnt" }] });
    const erNo = ev.sourceDocNo!;
    const evOf = (code: string) => prisma.assetEvent.findFirstOrThrow({ where: { sourceDocNo: erNo, asset: { code } } });
    const own = async (code: string) => (((await evOf(code)).attachments as { own?: boolean; url: string }[] | null) ?? []).filter((x) => x.own);

    console.log("1. 没有照片：转合作维修被挡住");
    assert((await fails(() => call(A, "route_batch", { assetCodes: [m1.code, m2.code], route: "PARTNER" }))) === "ROUTE_PARTNER_NEEDS_PHOTO", "两台都没有照片，转合作维修报 ROUTE_PARTNER_NEEDS_PHOTO");

    console.log("2. 挂照片的拒绝情况");
    assert((await fails(() => call(B, "add_machine_photos", { assetCode: m1.code, kind: "NAMEPLATE", files: [file("b")] }))) === "AGENT_NOT_YOUR_MACHINE", "另一个硅基 KAM 不能给别人客户的设备挂图");
    assert((await fails(() => call(A, "add_machine_photos", { assetCode: "ATH00000000", kind: "NAMEPLATE", files: [file("x")] }))) === "AGENT_NOT_YOUR_MACHINE", "不存在的设备：同一个回答");
    assert((await fails(() => call(A, "add_machine_photos", { assetCode: m1.code, kind: "SELFIE", files: [file("x")] }))) === "PHOTO_KIND", "不认识的类别被拒");
    assert((await fails(() => call(A, "add_machine_photos", { assetCode: m1.code, kind: "NAMEPLATE", files: [file("po", "pdf")] }))) === "PHOTO_NOT_A_PICTURE" && (await fails(() => call(A, "add_machine_photos", { assetCode: m1.code, kind: "NAMEPLATE", files: [{ name: "x.jpg", url: "https://elsewhere.example/x.jpg" }] }))) !== "ran" && (await fails(() => call(A, "add_machine_photos", { assetCode: m1.code, kind: "NAMEPLATE", files: [] }))) !== "ran", "不是照片或视频、不是本系统上传的文件、没有文件：都被拒");
    assert((await own(m1.code)).length === 0 && assetShots(await prisma.asset.findUniqueOrThrow({ where: { code: m1.code } })).length === 0, "以上都没有留下任何东西");

    console.log("3. 挂上铭牌照和整机照");
    const wasPayload = JSON.stringify({ ...((await evOf(m1.code)).payload as object), amendedAt: undefined });
    const r1 = await call(A, "add_machine_photos", { assetCode: m1.code.toLowerCase(), kind: "NAMEPLATE", files: [file("np1")] });
    await call(A, "add_machine_photos", { assetCode: m1.code, kind: "OVERVIEW", files: [file("ov1")] });
    const a1 = await prisma.asset.findUniqueOrThrow({ where: { code: m1.code } }), s1 = assetShots(a1);
    assert(r1.result.ok && s1.length === 2 && s1.some((x) => x.kind === "NAMEPLATE") && s1.some((x) => x.kind === "OVERVIEW") && a1.nameplatePhoto === file("np1").url, "设备档案上有铭牌照和整机照各一张，铭牌照成为档案的铭牌照片");
    assert((await own(m1.code)).length === 2 && r1.result.summary.includes(erNo), "同时挂到了这台设备的接收单上（它自己的照片）");
    assert(JSON.stringify({ ...((await evOf(m1.code)).payload as object), amendedAt: undefined }) === wasPayload && (await own(m2.code)).length === 0, "接收单上的故障、附件清单没被动；另一台没被碰");
    const again = await call(A, "add_machine_photos", { assetCode: m1.code, kind: "NAMEPLATE", files: [file("np1")] });
    assert(again.result.ok && assetShots(await prisma.asset.findUniqueOrThrow({ where: { code: m1.code } })).length === 2 && (await own(m1.code)).length === 2, "同一张再挂一次：不重复");
    assert((await prisma.auditLog.count({ where: { action: "ASSET_PHOTO_ADD", target: m1.code } })) === 2 && (await prisma.auditLog.count({ where: { action: "REPORT_AMENDED", target: erNo } })) === 2, "档案和接收单的改动都有审计");

    console.log("4. 只挂了一台：这一台走，另一台还等照片；补上后也走");
    const r = await call(A, "route_batch", { assetCodes: [m1.code, m2.code], route: "PARTNER" });
    const o1 = await prisma.serviceOrderAsset.findFirst({ where: { asset: { code: m1.code } }, include: { serviceOrder: true } }), o2 = await prisma.serviceOrderAsset.findFirst({ where: { asset: { code: m2.code } } });
    assert(r.result.ok && o1?.serviceOrder.mode === "PARTNER_REPAIR" && !o2, "有照片的那台开出了合作维修单，没照片的那台没有");
    await call(A, "add_machine_photos", { assetCode: m2.code, kind: "NAMEPLATE", files: [file("np2")] });
    await call(A, "add_machine_photos", { assetCode: m2.code, kind: "OVERVIEW", files: [file("ov2"), file("clip2", "mp4")] });
    await call(A, "route_batch", { assetCodes: [m2.code], route: "PARTNER" });
    const o2b = await prisma.serviceOrderAsset.findFirst({ where: { asset: { code: m2.code } }, include: { serviceOrder: true } });
    assert(o2b?.serviceOrder.mode === "PARTNER_REPAIR" && (await own(m2.code)).length === 3, "第二台补上照片（含一段视频）后也开出了合作维修单");
    console.log("MACHINE-PHOTOS OK");
  } finally {
    await prisma.repairRoutingRule.deleteMany({});
    for (const r of before) await prisma.repairRoutingRule.create({ data: { assetType: r.assetType, mode: r.mode, supplierId: r.supplierId, updatedBy: r.updatedBy } });
  }
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
