/**
 * 芒果's employee file (朱总 2026-12-12: "给 Agent 一个特殊编号 ESTH26000"). A silicon-based employee who never signs in:
 * no password, no mailbox, not in any list of people to pick, no pay. It exists so that everything 芒果 does is done in
 * its own name and stands in the audit log as "ESTH26000 芒果", next to the rule it acted on.
 * Only server code acts as 芒果 — no page and no assistant can, because nobody can sign in as it.
 */
import { prisma } from "@/lib/db";
import { MANGO_CODE } from "@/lib/agent";

let cached: { id: string; code: string; name: string; role: string; extraRoles: string[] } | null = null;

export async function mango() {
  if (cached) return cached;
  const select = { id: true, code: true, name: true, role: true, extraRoles: true } as const;
  let m = await prisma.employee.findUnique({ where: { code: MANGO_CODE }, select });
  if (!m) {
    const th = await prisma.legalEntity.findUnique({ where: { countryCode: "TH" }, select: { id: true } }) ?? await prisma.legalEntity.findFirstOrThrow({ select: { id: true } });
    m = await prisma.employee.upsert({
      where: { code: MANGO_CODE },
      update: {},
      // active: false keeps it out of every list of people to choose from and out of sign-in; "!" is no password at all
      create: { code: MANGO_CODE, entityId: th.id, name: "芒果 Mango", nameLocal: "芒果", kind: "SILICON", role: "ADMIN", passwordHash: "!", active: false, locale: "zh", position: "AI 调度 · 一本账" },
      select,
    });
  }
  cached = m;
  return m;
}
/** The file as an actor for the approval functions (they read code, role, entity). */
export async function mangoActor() {
  await mango();
  return prisma.employee.findUniqueOrThrow({ where: { code: MANGO_CODE } });
}
