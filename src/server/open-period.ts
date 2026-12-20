/**
 * 月底前全开 (朱总 2026-12-19: "月底前给所有人开所有的业务权限，先跑起来 … 看看大家常用的路径是什么，再做减法"; 12-18: "除了流程里
 * 签字角色不搞混"). Until the day set, every carbon employee carries the three business roles — Sales, Engineer,
 * Purchasing — on top of their own: every business page and action is theirs. What is a signature stays where it is,
 * because those roles are not handed out: the MD's approvals (POTH, margin, voids, rates), finance's tax invoices,
 * receipts, payments and cost recognition, HR's files and salaries. Silicon employees are opened the same way (朱总 2026-12-20).
 * The roles are data on the file (visible on the permissions page), put back per person at the first request after the day.
 */
import type { EmployeeRole } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";

export const OPEN_ROLES: EmployeeRole[] = ["SALES", "ENGINEER", "PURCHASING"];
const widen = (role: string, extra: string[]) => [...new Set([...extra, ...OPEN_ROLES])].filter((x) => x !== role && x !== "MD") as EmployeeRole[];

export async function openAll(actorCode: string, until: Date) {
  const a = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(a, "MD")) throw new Error("MD_ONLY");
  if (!(until > new Date())) throw new Error("OPEN_UNTIL_PAST");
  // 硅基员工和碳基员工一样全开 (朱总 2026-12-20: "硅基员工的权限：按照碳基员工的处理方式一样，都全开。月底再做减法")
  const people = await prisma.employee.findMany({ where: { active: true, role: { not: "MD" } } });
  for (const e of people) await prisma.employee.update({ where: { id: e.id }, data: { openBefore: e.openUntil ? e.openBefore : e.extraRoles, extraRoles: widen(e.role, e.extraRoles), openUntil: until } });
  await audit(a.id, "OPEN_PERIOD", "ALL", { on: true, until: until.toISOString(), people: people.length, roles: OPEN_ROLES });
  return people.length;
}

export async function closeAll(actorCode: string) {
  const a = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!hasRole(a, "MD")) throw new Error("MD_ONLY");
  const people = await prisma.employee.findMany({ where: { openUntil: { not: null } } });
  for (const e of people) await prisma.employee.update({ where: { id: e.id }, data: { extraRoles: e.openBefore.filter((x) => x !== e.role), openBefore: [], openUntil: null } });
  await audit(a.id, "OPEN_PERIOD", "ALL", { on: false, people: people.length });
  return people.length;
}

/** The day has passed: this person's extra roles go back to what they were. Called where the signed-in person is loaded. */
export async function closeIfDue<T extends { id: string; role: EmployeeRole; extraRoles: EmployeeRole[]; openUntil: Date | null; openBefore: EmployeeRole[] }>(e: T): Promise<T> {
  if (!e.openUntil || e.openUntil > new Date()) return e;
  const extraRoles = e.openBefore.filter((x) => x !== e.role);
  await prisma.employee.update({ where: { id: e.id }, data: { extraRoles, openBefore: [], openUntil: null } });
  await prisma.auditLog.create({ data: { actorId: e.id, action: "OPEN_PERIOD_ENDED", target: "SELF", detail: { back: extraRoles } } });
  return { ...e, extraRoles, openBefore: [], openUntil: null };
}

export async function openState() {
  const [n, first] = await Promise.all([prisma.employee.count({ where: { openUntil: { gt: new Date() } } }), prisma.employee.findFirst({ where: { openUntil: { gt: new Date() } }, select: { openUntil: true } })]);
  return { people: n, until: first?.openUntil ?? null };
}

/** The paths people took: per own role, the pages opened most in the last `days` days, and the pages nobody opened. */
export async function trodden(days = 14) {
  const from = new Date(Date.now() + 7 * 3600_000 - days * 86400_000).toISOString().slice(0, 10);
  const rows = await prisma.pageVisit.groupBy({ by: ["role", "path"], where: { day: { gte: from } }, _sum: { count: true }, _count: { employeeId: true } });
  const people = await prisma.pageVisit.findMany({ where: { day: { gte: from } }, distinct: ["employeeId", "path"], select: { role: true, path: true } });
  const who = new Map<string, number>();
  for (const p of people) who.set(`${p.role}|${p.path}`, (who.get(`${p.role}|${p.path}`) ?? 0) + 1);
  return rows.map((r) => ({ role: r.role, path: r.path, opens: r._sum.count ?? 0, people: who.get(`${r.role}|${r.path}`) ?? 0 })).sort((a, b) => b.opens - a.opens);
}
