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

/**
 * The work key a request carries, however the caller's HTTP library sends it (朱总 2026-12-20: a bot tried
 * `Authorization: Bearer`, `Authorization: ApiKey` and `X-API-Key` in turn): `Authorization: Bearer <key>` is the
 * documented form; `Authorization: ApiKey|Api-Key|Token <key>`, a bare key in Authorization, and `X-API-Key: <key>`
 * are taken too. Only the shape is looked at here — whether the key is in force is the caller's next question.
 */
export function agentKeyIn(h: { get(name: string): string | null }): string | null {
  const shape = /^(dk_[A-Za-z0-9_]{20,120})$/;
  const auth = (h.get("authorization") ?? "").trim().replace(/^(Bearer|ApiKey|Api-Key|Token)\s*[:=]?\s+/i, "");
  for (const v of [auth, (h.get("x-api-key") ?? "").trim(), (h.get("x-agent-key") ?? "").trim()]) { const m = shape.exec(v); if (m) return m[1]; }
  return null;
}

/** Who is calling: the employee behind the Bearer key, or why not (no key, unknown or ended key, file closed, too fast). */
export async function agentFromRequest(req: Request): Promise<{ who: AgentWho } | { error: string; status: number }> {
  const key = agentKeyIn(req.headers);
  if (!key) return { error: "AGENT_KEY_MISSING", status: 401 };
  const k = await prisma.agentKey.findUnique({ where: { hash: hash(key) }, include: { employee: { select: { id: true, code: true, name: true, role: true, extraRoles: true, position: true, active: true, kind: true, agentPausedAt: true } } } });
  if (!k || k.revokedAt) return { error: "AGENT_KEY_UNKNOWN", status: 401 };
  if (!k.employee.active || k.employee.kind !== "SILICON") return { error: "AGENT_KEY_INACTIVE", status: 403 };
  if (k.employee.agentPausedAt) return { error: "AGENT_PAUSED", status: 403 }; // 暂停 (2026-12-19): the key and the file stay, the bot waits
  if (tooFast(k.id)) return { error: "AGENT_TOO_FAST", status: 429 };
  // the count is a hint for the MD's page; a lost update under load does not matter
  void prisma.agentKey.update({ where: { id: k.id }, data: { lastUsedAt: new Date(), useCount: { increment: 1 } } }).catch(() => {});
  const { active: _a, kind: _k, agentPausedAt: _p, ...e } = k.employee;
  return { who: { ...e, keyId: k.id } };
}

// ───────────── 硅基员工档案 (朱总 2026-12-19) ─────────────

/** 在岗 ↔ 暂停 ↔ 停用, by the MD. 暂停: the key is refused, everything stays. 停用: the key ends, the file stays, a reason is written. */
export async function setAgentState(input: { actorCode: string; code: string; to: "ON" | "PAUSED" | "OFF"; note?: string }) {
  const a = await md(input.actorCode);
  const e = await prisma.employee.findUniqueOrThrow({ where: { code: input.code } });
  if (e.kind !== "SILICON" || e.code === MANGO_CODE) throw new Error("AGENT_KEY_SILICON_ONLY");
  const note = input.note?.trim().slice(0, 300) || null;
  if (input.to === "OFF" && !note) throw new Error("AGENT_OFF_REASON");
  await prisma.$transaction(async (tx) => {
    if (input.to === "OFF") {
      await tx.agentKey.updateMany({ where: { employeeId: e.id, revokedAt: null }, data: { revokedAt: new Date(), revokedBy: a.code, revokeNote: "switched off" } });
      await tx.employee.update({ where: { id: e.id }, data: { active: false, agentOffReason: note, agentPausedAt: null, agentPauseNote: null } });
    } else if (input.to === "PAUSED") await tx.employee.update({ where: { id: e.id }, data: { agentPausedAt: new Date(), agentPauseNote: note } });
    else await tx.employee.update({ where: { id: e.id }, data: { active: true, agentPausedAt: null, agentPauseNote: null, agentOffReason: null } });
    await audit(a.id, "AGENT_STATE", e.code, { to: input.to, note }, tx);
  });
}

/** What the system knows of a bot's work: this month's actions, what it was refused, its last 20 actions, the changes to its file. */
export async function agentWork(employeeId: string, code: string) {
  const now = new Date(), from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 7 * 3600_000);
  const day = new Date(now.getTime() + 7 * 3600_000); day.setUTCHours(0, 0, 0, 0); const today = new Date(day.getTime() - 7 * 3600_000);
  const [month, todayN, refused, orders, last, changes] = await Promise.all([
    prisma.auditLog.count({ where: { actorId: employeeId, at: { gte: from }, action: { not: "AGENT_NEEDS_PERSON" } } }),
    prisma.auditLog.count({ where: { actorId: employeeId, at: { gte: today }, action: { not: "AGENT_NEEDS_PERSON" } } }),
    prisma.auditLog.count({ where: { actorId: employeeId, at: { gte: from }, action: "AGENT_NEEDS_PERSON" } }),
    prisma.auditLog.findMany({ where: { actorId: employeeId, at: { gte: from }, target: { startsWith: "QT" } }, distinct: ["target"], select: { target: true }, take: 500 }),
    prisma.auditLog.findMany({ where: { actorId: employeeId }, orderBy: { at: "desc" }, take: 20, select: { at: true, action: true, target: true } }),
    prisma.auditLog.findMany({ where: { target: code, action: { in: ["EMPLOYEE_CREATE", "EMPLOYEE_UPDATE", "EMPLOYEE_KIND", "AGENT_KEY_ISSUED", "AGENT_KEY_REVOKED", "AGENT_STATE", "AGENT_FILE"] } }, orderBy: { at: "desc" }, take: 15, select: { at: true, action: true, detail: true, actor: { select: { code: true, name: true } } } }),
  ]);
  return { month, today: todayN, refused, orders: orders.length, last, changes };
}
