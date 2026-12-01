/**
 * 人才池 (朱总 2026-12-01) against a real database: a CV becomes a file, the file moves through screening and
 * interviews, a person who fits but not now goes to the pool with the date of the next contact, and the bell of who
 * follows the file says so on that day. Invented people only.
 *   npx tsx scripts/dev/probe-talent.ts
 */
import { prisma } from "../../src/lib/db";
import { candidateFile, createCandidate, interviewResult, listCandidates, logContact, moveCandidate, planInterview, talentNotices, updateCandidate } from "../../src/server/talent";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`TALENT FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };
const iso = (d: Date) => d.toISOString().slice(0, 10);

async function main() {
  const hr = await prisma.employee.findFirstOrThrow({ where: { role: "HR", active: true } });
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: "ETH2611001" } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-8), phone = `+66 8${stamp}`;
  const day = (n: number) => iso(new Date(Date.now() + n * 86_400_000));

  console.log("简历进来");
  const c = await createCandidate(hr.code, { name: `Probe Candidate ${stamp}`, position: "Drive service engineer", phone, email: `probe${stamp}@example.com`, source: "JobThai", experienceYears: 6, skills: "SINAMICS, ACS880, PLC S7-1500; Thai, English",
    careers: [{ fromYm: "2021-03", company: "Sample Automation Co., Ltd.", title: "Service engineer", summary: "VFD repair and commissioning" }], attachments: [{ name: "cv.pdf", url: "/api/uploads/probe-cv.pdf", kind: "CV" }] });
  assert(c.stage === "NEW" && c.ownerId === hr.id && (c.attachments as unknown[]).length === 1, "建了一份档案：新简历，跟进人是录入的 HR，简历原件跟着档案");
  assert((await refused(() => createCandidate(hr.code, { name: "Same Person", position: "x", phone }))) === "TALENT_EXISTS", "同一个电话的人不建第二份档案");
  assert((await refused(() => createCandidate(eng.code, { name: "X", position: "y" }))) === "NO_PERMISSION" && (await listCandidates(eng)).length === 0 && (await candidateFile(eng, c.id)) === null, "工程师不能建，也看不到");
  assert((await refused(() => createCandidate(hr.code, { name: "", position: "y" }))) === "TALENT_NAME_REQUIRED", "姓名和岗位必填");

  console.log("筛选和面试");
  assert((await refused(() => moveCandidate(hr.code, c.id, "REJECTED"))) === "TALENT_REASON_REQUIRED", "结束档案必须写原因");
  assert((await refused(() => moveCandidate(hr.code, c.id, "HIRED"))) === "TALENT_NO_SUCH_MOVE", "新简历不能直接变成已入职");
  await moveCandidate(hr.code, c.id, "SCREENED");
  await planInterview(hr.code, c.id, { at: new Date(Date.now() - 2 * 86_400_000).toISOString(), who: "Engineering lead" });
  let f = (await candidateFile(hr, c.id))!;
  assert(f.stage === "INTERVIEW" && f.events.some((e) => e.kind === "INTERVIEW" && e.result === "PENDING"), "约了面试，档案进入「面试中」");
  let bell = await talentNotices(hr);
  assert(bell.some((n) => n.kind === "talentInterview" && n.id === c.id && n.days <= -1) && !(await talentNotices(md)).some((n) => n.id === c.id), "面试过了两天还没记结果：提醒跟进的 HR，不提醒别人");
  await interviewResult(hr.code, f.events.find((e) => e.kind === "INTERVIEW")!.id, { result: "PASS", note: "Knows SINAMICS well" });
  assert(!(await talentNotices(hr)).some((n) => n.kind === "talentInterview" && n.id === c.id), "记了结果，提醒消失");

  console.log("人才池：合适，但现在不招");
  assert((await refused(() => moveCandidate(hr.code, c.id, "POOL"))) === "TALENT_NEXT_CONTACT_REQUIRED", "放进人才池必须定下次联系的日期");
  await moveCandidate(hr.code, c.id, "POOL", { nextContactAt: day(30), readyWhen: "when the second repair team opens" });
  f = (await candidateFile(hr, c.id))!;
  assert(f.stage === "POOL" && f.due != null && f.due >= 29 && f.readyWhen === "when the second repair team opens" && !(await talentNotices(hr)).some((n) => n.id === c.id), "进了人才池：30 天后联系，写着公司到什么阶段招进来；没到日子不提醒");
  await prisma.candidate.update({ where: { id: c.id }, data: { nextContactAt: new Date(`${day(-3)}T00:00:00Z`) } });
  bell = await talentNotices(hr);
  const row = (await listCandidates(hr)).find((x) => x.id === c.id)!;
  assert(bell.some((n) => n.kind === "talentContact" && n.id === c.id && n.days <= -2) && row.due != null && row.due < 0, "到了日子没联系：铃铛提醒，列表里标出已过几天");
  assert((await refused(() => logContact(hr.code, c.id, { kind: "CONTACT", note: "called", who: "phone" }))) === "TALENT_NEXT_CONTACT_REQUIRED", "人才池里记一次联系，必须同时定下一次");
  await logContact(hr.code, c.id, { kind: "CONTACT", note: "Called: still interested, contract ends in March", who: "phone", nextContactAt: day(45) });
  await logContact(hr.code, c.id, { kind: "NOTE", note: "Ask again after the Rayong plant order is confirmed" });
  f = (await candidateFile(hr, c.id))!;
  assert(f.due != null && f.due >= 44 && !(await talentNotices(hr)).some((n) => n.id === c.id) && f.events.filter((e) => e.kind === "CONTACT" || e.kind === "NOTE").length === 2, "联系之后日期往后推，提醒消失；联系和备注都在时间线上");

  console.log("时机到了");
  await updateCandidate(md.code, c.id, { name: c.name, position: "Senior drive service engineer", phone, rating: 5, attachments: [{ name: "cv-2027.pdf", url: "/api/uploads/probe-cv2.pdf" }], ownerCode: md.code });
  f = (await candidateFile(md, c.id))!;
  assert(f.position.startsWith("Senior") && f.rating === 5 && (f.attachments as unknown[]).length === 2 && f.ownerId === md.id, "MD 改了岗位和评分、补了新简历（旧的还在）、换了跟进人");
  await planInterview(md.code, c.id, { at: new Date(Date.now() + 86_400_000).toISOString(), who: "MD" });
  await moveCandidate(md.code, c.id, "OFFER");
  await moveCandidate(md.code, c.id, "HIRED", { employeeCode: eng.code });
  f = (await candidateFile(md, c.id))!;
  assert(f.stage === "HIRED" && f.employee?.code === eng.code && f.nextContactAt === null && (await refused(() => moveCandidate(md.code, c.id, "POOL", { nextContactAt: day(5) }))) === "TALENT_NO_SUCH_MOVE", "发了录用、入职、关联到员工档案；已入职的档案不再移动");
  assert((await prisma.candidate.count({ where: { id: c.id } })) === 1 && f.events.filter((e) => e.kind === "STAGE").length >= 5, "档案没有被删掉过，每次阶段变化都有记录");

  console.log("不合适的也留档，以后可以重新打开");
  const d = await createCandidate(hr.code, { name: `Probe Other ${stamp}`, position: "Sales" });
  await moveCandidate(hr.code, d.id, "REJECTED", { reason: "No industrial sales experience" });
  assert((await candidateFile(hr, d.id))!.closedReason === "No industrial sales experience", "原因记在档案上");
  await moveCandidate(hr.code, d.id, "POOL", { nextContactAt: day(180) });
  assert((await candidateFile(hr, d.id))!.stage === "POOL" && (await candidateFile(hr, d.id))!.closedReason === null, "半年后再看：重新打开放进人才池");
  console.log("TALENT PASSED");
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
