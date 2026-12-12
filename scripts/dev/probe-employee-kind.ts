/**
 * 碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12) against a real database: new files are numbered by kind and year; the
 * MD changes a file's kind and its number follows; every text that named the old number is rewritten, the audit log and
 * file names are not; the old number still leads to the file; nobody else may do it.
 *   BUSINESS_CLOSURE=on npx tsx scripts/dev/probe-employee-kind.ts
 */
import { prisma } from "../../src/lib/db";
import { createEmployee } from "../../src/server/opd";
import { applyRenumber, renumberPlan, setEmployeeKind } from "../../src/server/employee-renumber";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`KIND FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (f: () => Promise<unknown>, re: RegExp, m: string) => { try { await f(); } catch (e) { assert(re.test((e as Error).message), `${m} (${(e as Error).message.slice(0, 60)})`); return; } throw new Error(`KIND FAIL: ${m} — was not refused`); };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { id: md.entityId } });
  const stamp = Date.now().toString().slice(-6);
  const joinedAt = new Date("2031-03-05T03:00:00Z"); // a year of its own, so the numbers are this probe's

  console.log("1. 新建档案：按碳基 / 硅基和年度编号");
  const before = await prisma.employee.count({ where: { code: { startsWith: `EC${entity.countryCode}31` } } });
  const person = await createEmployee({ actorCode: md.code, entityCode: entity.code, name: `Probe Person ${stamp}`, role: "ENGINEER", email: `person${stamp}@example.test`, joinedAt });
  assert(new RegExp(`^EC${entity.countryCode}31\\d{3}$`).test(person.code) && person.kind === "CARBON" && Number(person.code.slice(-3)) >= before + 1, `碳基员工 ${person.code}：ECTH + 入职年度 + 三位数字，没有月份`);
  const ai = await createEmployee({ actorCode: md.code, entityCode: entity.code, name: `Probe AI ${stamp}`, role: "ENGINEER", kind: "SILICON", joinedAt });
  assert(new RegExp(`^ES${entity.countryCode}31\\d{3}$`).test(ai.code) && ai.kind === "SILICON" && ai.email === null, `硅基员工 ${ai.code}：ESTH 自己一个序列，可以没有邮箱`);
  await refused(() => createEmployee({ actorCode: md.code, entityCode: entity.code, name: "No mail", role: "ENGINEER", joinedAt }), /INVALID_INPUT:email/, "碳基员工没有登录邮箱：不能建");
  const next = await createEmployee({ actorCode: md.code, entityCode: entity.code, name: `Probe Person B ${stamp}`, role: "SALES", email: `personb${stamp}@example.test`, joinedAt });
  assert(Number(next.code.slice(-3)) === Number(person.code.slice(-3)) + 1, `下一位碳基员工接着编：${next.code}`);

  console.log("2. 改类别：编号跟着换，引用跟着改");
  await refused(() => setEmployeeKind({ code: next.code, kind: "SILICON", actorCode: person.code }), /NO_PERMISSION/, "工程师不能改别人的类别");
  await refused(() => setEmployeeKind({ code: md.code, kind: "SILICON", actorCode: md.code }), /KIND_NOT_YOURSELF/, "朱总不能把自己改成硅基");
  const rate = await prisma.fxRate.findFirst({ select: { id: true, setBy: true } });
  const sig = `sig-${next.code}-probe.png`;
  await prisma.employee.update({ where: { id: next.id }, data: { signatureFile: sig } });
  const po = await prisma.purchaseOrder.findFirst({ select: { id: true, approvalNote: true, approvedBy: true } });
  if (po) await prisma.purchaseOrder.update({ where: { id: po.id }, data: { approvalNote: `asked ${next.code}, then ${next.code}; see /people/${next.code}` } });
  if (rate) await prisma.fxRate.update({ where: { id: rate.id }, data: { setBy: next.code } });
  const audits = await prisma.auditLog.count({ where: { target: next.code } });
  const r = await setEmployeeKind({ code: next.code, kind: "SILICON", actorCode: md.code });
  const moved = await prisma.employee.findUniqueOrThrow({ where: { id: next.id } });
  assert(r.code === moved.code && new RegExp(`^ES${entity.countryCode}31\\d{3}$`).test(moved.code) && moved.code !== ai.code && moved.kind === "SILICON" && moved.formerCode === next.code, `${next.code} → ${moved.code}：改成硅基，换了 ESTH 的新编号，原编号留在档案上`);
  if (rate) assert((await prisma.fxRate.findUniqueOrThrow({ where: { id: rate.id } })).setBy === moved.code, "别处写着这个编号的地方（谁设的汇率）跟着改了");
  if (po) assert((await prisma.purchaseOrder.findUniqueOrThrow({ where: { id: po.id } })).approvalNote === `asked ${moved.code}, then ${moved.code}; see /people/${next.code}`, "一句话里出现两次的都改了；写在网址里的不动（旧链接仍然打得开）");
  assert(moved.signatureFile === sig, "签名文件的名字不动");
  assert((await prisma.auditLog.count({ where: { target: next.code } })) === audits && (await prisma.auditLog.count({ where: { action: "EMPLOYEE_RENUMBERED", target: moved.code } })) === 1, "操作记录里原来的记录不改，另记一条「改了编号」");
  assert((await prisma.employee.findFirst({ where: { formerCode: next.code } }))?.id === next.id, "按原编号仍然找得到这份档案");
  const third = await createEmployee({ actorCode: md.code, entityCode: entity.code, name: `Probe Person C ${stamp}`, role: "SALES", email: `personc${stamp}@example.test`, joinedAt });
  assert(third.code !== next.code && Number(third.code.slice(-3)) === Number(next.code.slice(-3)) + 1, `空出来的 ${next.code} 不再发给别人：下一位是 ${third.code}`);
  const back = await setEmployeeKind({ code: moved.code, kind: "CARBON", actorCode: md.code });
  assert(new RegExp(`^EC${entity.countryCode}31\\d{3}$`).test(back.code) && back.code !== third.code && back.code !== person.code, `改回碳基：${back.code}，不和别人重号`);

  console.log("3. 没有要改的就什么都不改");
  const mine = new Set([person.id, ai.id, next.id, third.id]);
  assert((await renumberPlan()).every((x) => !mine.has(x.id)) && (await applyRenumber({ actorCode: md.code, only: [person.code, ai.code, back.code, third.code] })).plan.length === 0, "已经是新编号的档案：再跑一遍，一个都不动");
  await refused(() => applyRenumber({ actorCode: person.code }), /NO_PERMISSION/, "整体改编号只有朱总能做");
  if (rate) await prisma.fxRate.update({ where: { id: rate.id }, data: { setBy: rate.setBy } });
  if (po) await prisma.purchaseOrder.update({ where: { id: po.id }, data: { approvalNote: po.approvalNote } });
  console.log("EMPLOYEE KIND PROBE OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
