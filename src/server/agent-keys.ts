/**
 * 工作钥匙 (朱总 2026-12-14 13:13: "这几个 KAM 是 Grok bot，不同的 bot。你给他们各自生成钥匙。Thomas Herman 也是 Grok bot").
 * A 硅基员工 that runs outside the system works in it through /api/agent/v1 with its own key — never with a password on
 * the login page, never with somebody else's account. The key stands for that one employee: what it may see and do is
 * that employee's role, and everything it does is written in that employee's name.
 *
 * Only the MD makes or ends keys; only an active 硅基员工 (not 芒果, who works inside the system) gets one; one key is in
 * force per employee — a new key ends the old. Only the SHA-256 is stored; the key is handed out once, in the answer
 * to the MD's own request, and appears in no log, page address or audit row.
 */
import { createHash, randomBytes } from "node:crypto";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { MANGO_CODE } from "@/lib/agent";
import { audit } from "@/server/audit";

const hash = (key: string) => createHash("sha256").update(key).digest("hex");
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
function secret(n = 40) { const b = randomBytes(n); let s = ""; for (let i = 0; i < n; i++) s += ALPHABET[b[i] % ALPHABET.length]; return s; }

async function md(actorCode: string) {
  const a = await prisma.employee.findUnique({ where: { code: actorCode } });
  if (!a || !a.active || !hasRole(a, "MD")) throw new Error("MD_ONLY");
  return a;
}

/** Make the key of a 硅基员工 (ending the one in force). The answer is the only place the key ever appears. */
export async function issueAgentKey(input: { actorCode: string; code: string }): Promise<{ key: string; prefix: string; code: string }> {
  const a = await md(input.actorCode);
  const e = await prisma.employee.findUnique({ where: { code: input.code } });
  if (!e) throw new Error("NOT_FOUND");
  if (e.kind !== "SILICON" || e.code === MANGO_CODE) throw new Error("AGENT_KEY_SILICON_ONLY");
  if (!e.active) throw new Error("AGENT_KEY_INACTIVE");
  const key = `dk_${e.code}_${secret()}`;
  const prefix = key.slice(0, e.code.length + 8);
  await prisma.$transaction(async (tx) => {
    await tx.agentKey.updateMany({ where: { employeeId: e.id, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: a.code, revokeNote: "replaced" } });
    await tx.agentKey.create({ data: { employeeId: e.id, hash: hash(key), prefix, createdBy: a.code } });
    await audit(a.id, "AGENT_KEY_ISSUED", e.code, { prefix }, tx);
  });
  return { key, prefix, code: e.code };
}

/** End the key in force; the bot can do nothing more until the MD makes a new one. */
export async function revokeAgentKey(input: { actorCode: string; code: string; note?: string }) {
  const a = await md(input.actorCode);
  const e = await prisma.employee.findUniqueOrThrow({ where: { code: input.code } });
  const r = await prisma.agentKey.updateMany({ where: { employeeId: e.id, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: a.code, revokeNote: input.note?.slice(0, 200) || null } });
  if (r.count) await audit(a.id, "AGENT_KEY_REVOKED", e.code, { note: input.note ?? null });
  return { revoked: r.count };
}

/** Every 硅基员工 (but 芒果) with its key in force, for the MD's page. Never the key itself. */
export async function agentKeyList() {
  const people = await prisma.employee.findMany({ where: { kind: "SILICON", code: { not: MANGO_CODE } }, orderBy: { code: "asc" }, select: { code: true, name: true, role: true, position: true, active: true, agentKeys: { where: { revokedAt: null }, take: 1, select: { prefix: true, createdAt: true, lastUsedAt: true, useCount: true } } } });
  return people.map(({ agentKeys, ...p }) => ({ ...p, key: agentKeys[0] ?? null }));
}

// ───────────── the bot's side ─────────────

const hits = new Map<string, number[]>();
/** 120 calls a minute per key: a bot in a loop must not take the 4 GB machine with it. */
function tooFast(id: string, perMinute = 120) {
  const now = Date.now(), a = (hits.get(id) ?? []).filter((t) => now - t < 60_000);
  a.push(now); hits.set(id, a);
  return a.length > perMinute;
}

export type AgentWho = { id: string; code: string; name: string; role: string; extraRoles: string[]; position: string | null; keyId: string };

/** Who is calling: the employee behind the Bearer key, or why not (no key, unknown or ended key, file closed, too fast). */
export async function agentFromRequest(req: Request): Promise<{ who: AgentWho } | { error: string; status: number }> {
  const m = /^Bearer\s+(dk_[A-Za-z0-9_]{20,120})\s*$/.exec(req.headers.get("authorization") ?? "");
  if (!m) return { error: "AGENT_KEY_MISSING", status: 401 };
  const k = await prisma.agentKey.findUnique({ where: { hash: hash(m[1]) }, include: { employee: { select: { id: true, code: true, name: true, role: true, extraRoles: true, position: true, active: true, kind: true } } } });
  if (!k || k.revokedAt) return { error: "AGENT_KEY_UNKNOWN", status: 401 };
  if (!k.employee.active || k.employee.kind !== "SILICON") return { error: "AGENT_KEY_INACTIVE", status: 403 };
  if (tooFast(k.id)) return { error: "AGENT_TOO_FAST", status: 429 };
  // the count is a hint for the MD's page; a lost update under load does not matter
  void prisma.agentKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date(), useCount: { increment: 1 } } }).catch(() => {});
  const { active: _a, kind: _k, ...e } = k.employee;
  return { who: { ...e, keyId: k.id } };
}
