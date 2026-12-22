/**
 * 人才池 through a work key (硅基员工反馈 2026-12-22): an HR bot finds, files, completes and moves candidates with the same
 * rules as the page; a bot of another role is told the pool is HR's. Invented people only.
 *   npx tsx scripts/dev/probe-agent-talent.ts
 */
import { prisma } from "../../src/lib/db";
import { callTool, toolList } from "../../src/server/agent-api";
import type { AgentWho } from "../../src/server/agent-keys";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`AGENT-TALENT FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const stamp = Date.now().toString().slice(-7);
  const mk = async (role: "HR" | "SALES") => {
    const e = await prisma.employee.create({ data: { code: `ESTH97${role === "HR" ? 1 : 2}${stamp.slice(-4)}`, entityId: md.entityId, name: `Probe ${role} bot ${stamp}`, email: `bot-${role}-${stamp}@example.test`, role, kind: "SILICON", passwordHash: "!" } as never });
    return { id: e.id, code: e.code, name: e.name, role: e.role, extraRoles: e.extraRoles, position: null, keyId: "probe" } satisfies AgentWho;
  };
  const hr = await mk("HR"), sales = await mk("SALES");
  const call = async <T = Record<string, unknown>>(who: AgentWho, name: string, input: Record<string, unknown>) => (await callTool(who, name, input)).result as T;

  console.log("1. 工具都在清单里；不是人事的钥匙被明确告知");
  const names = toolList().map((t) => t.name);
  for (const n of ["search_candidates", "get_candidate", "create_candidate", "update_candidate", "move_candidate", "log_candidate_event"]) assert(names.includes(n), `清单里有 ${n}`);
  assert((await refused(() => call(sales, "search_candidates", {}))) === "TALENT_HR_ONLY" && (await refused(() => call(sales, "create_candidate", { name: "X", position: "y" }))) === "TALENT_HR_ONLY", "销售的钥匙查不了也建不了：TALENT_HR_ONLY");
  assert((await refused(() => call(hr, "create_candidate", { name: "No Position" }))).startsWith("AGENT_MISSING_FIELD:position"), "缺必填字段时说出是哪个字段");

  console.log("2. 新建、查重、查询");
  const phone = `+66 8${stamp}0`;
  const made = await call<{ id: string; stage: string }>(hr, "create_candidate", { name: `Probe Person ${stamp}`, position: "Drive service engineer", phone, email: `p${stamp}@example.com`, source: "JobThai", rating: 4, experienceYears: 6, skills: "VFD repair", careers: [{ fromYm: "2021-03", company: "Sample Automation Co., Ltd.", title: "Service engineer" }], files: [{ name: "cv.pdf", url: `/api/uploads/files/probe-${stamp}.pdf` }] });
  assert(made.stage === "NEW", "建了一份档案，阶段是新简历");
  assert((await refused(() => call(hr, "create_candidate", { name: "Same", position: "x", phone }))) === `TALENT_EXISTS:${made.id}`, "同一个电话不建第二份，并告知已有档案的编号");
  assert((await refused(() => call(hr, "create_candidate", { name: "Bad File", position: "x", files: [{ name: "cv.pdf", url: "https://elsewhere.example/cv.pdf" }] }))).startsWith("TALENT_FILE_NOT_OURS"), "外面的链接不能当附件");
  const found = await call<{ id: string; stage: string }[]>(hr, "search_candidates", { q: stamp });
  assert(found.length === 1 && found[0].id === made.id && (await call<unknown[]>(hr, "search_candidates", { q: stamp, stage: "POOL" })).length === 0, "按名字查得到；按阶段筛选");

  console.log("3. 只改发过来的字段");
  const up = await call<{ changed: string[]; filesAdded: number }>(hr, "update_candidate", { id: made.id, skills: "VFD and servo repair", note: "", files: [{ name: "cert.pdf", url: `/api/uploads/files/probe-cert-${stamp}.pdf` }] });
  const file = await call<Record<string, unknown> & { files: unknown[]; timeline: { eventId: string; kind: string }[]; careers: unknown[] }>(hr, "get_candidate", { id: made.id });
  assert(up.changed.join() === "skills" && file.skills === "VFD and servo repair" && file.phone === phone && file.source === "JobThai" && file.rating === 4 && file.experienceYears === 6, "只改了技能；电话、来源、评分、年限都还在");
  assert(file.files.length === 2 && file.careers.length === 1, "附件是加上去的，原来的简历还在；履历没被清掉");

  console.log("4. 阶段、面试、联系记录");
  assert((await refused(() => call(hr, "move_candidate", { id: made.id, to: "REJECTED" }))) === "TALENT_REASON_REQUIRED", "结束档案要写原因");
  await call(hr, "move_candidate", { id: made.id, to: "SCREENED" });
  await call(hr, "log_candidate_event", { id: made.id, kind: "INTERVIEW", at: new Date(Date.now() - 3600_000).toISOString(), who: "MD" });
  const f2 = await call<{ stage: string; timeline: { eventId: string; kind: string; result: string | null }[] }>(hr, "get_candidate", { id: made.id });
  const iv = f2.timeline.find((e) => e.kind === "INTERVIEW")!;
  assert(f2.stage === "INTERVIEW" && iv.result === "PENDING", "约了面试，档案进入面试阶段");
  await call(hr, "log_candidate_event", { id: made.id, kind: "RESULT", eventId: iv.eventId, result: "HOLD", note: "good, no opening now" });
  assert((await refused(() => call(hr, "move_candidate", { id: made.id, to: "POOL" }))).startsWith("TALENT_"), "进人才池必须给下次联系的日期");
  await call(hr, "move_candidate", { id: made.id, to: "POOL", nextContactAt: "2027-03-01", readyWhen: "when the second service team is opened" });
  assert((await refused(() => call(hr, "log_candidate_event", { id: made.id, kind: "CONTACT", note: "called" }))) === "TALENT_NEXT_CONTACT_REQUIRED", "池里的人联系之后必须定下一次");
  await call(hr, "log_candidate_event", { id: made.id, kind: "CONTACT", note: "called, still interested", nextContactAt: "2027-06-01" });
  const f3 = await call<{ stage: string; nextContactAt: string; timeline: unknown[] }>(hr, "get_candidate", { id: made.id });
  assert(f3.stage === "POOL" && f3.nextContactAt === "2027-06-01" && f3.timeline.length >= 6, "在池里，下次联系日期更新了，每一步都在时间线上");
  assert((await refused(() => call(hr, "get_candidate", { id: "nope" }))) === "TALENT_NOT_FOUND", "不存在的档案：查无此人");
  assert((await prisma.auditLog.count({ where: { actorId: hr.id, action: { startsWith: "CANDIDATE_" } } })) >= 3, "每次改动都记在这个硅基员工自己名下");
  console.log("AGENT-TALENT OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); }).finally(() => prisma.$disconnect());
