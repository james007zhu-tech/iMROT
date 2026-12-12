/**
 * 碳基员工 ECTH / 硅基员工 ESTH (朱总 2026-12-12: "把现在所有的 ETH 里边的碳基员工改成 ECTH，所有的硅基员工改成 ESTH。入职时间
 * 或者流水号改成年度加上三位数字就行，不需要月份").
 *
 * A file's number changes — the person behind it does not: every link between records is the file's id. What does name
 * a number as text (who approved, who paid, who set a rate …) is rewritten with it, so no record points at a number that
 * no longer exists; the old number stays on the file (`formerCode`) and is still found by the search and by old links.
 * Two things are left exactly as they were written: the audit log (history says what was true then) and anything that
 * is part of a file name or an address (a signature file, an upload, a saved link) — those are found through the file.
 *
 * `renumberPlan` only reads and says what would change; `applyRenumber` does it, in one transaction.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { kindOfEmployeeCode, type EmployeeKindCode } from "@/lib/numbering";
import { audit } from "@/server/audit";
import { planRenumber, type Renumber } from "@/lib/employee-renumber";

export type { Renumber };

export async function renumberPlan(siliconCodes: string[] = []): Promise<Renumber[]> {
  const rows = await prisma.employee.findMany({ select: { id: true, code: true, name: true, kind: true, formerCode: true }, orderBy: { code: "asc" } });
  const known = new Set(rows.map((r) => r.code));
  for (const c of siliconCodes) if (!known.has(c)) throw new Error(`RENUMBER_UNKNOWN:${c}`);
  return planRenumber(rows, new Set(siliconCodes), rows.map((r) => r.formerCode).filter((c): c is string => !!c));
}

/** Text that is never rewritten: file names and what history wrote. */
const SKIP: Record<string, string[] | "*"> = { AuditLog: "*", Employee: ["code", "formerCode", "signatureFile", "email", "personalEmail"], LegalEntity: ["stampFile"], DocSeal: ["file", "contentHash", "sha256", "code"], _prisma_migrations: "*" };
/** a number standing by itself — not inside a file name, an address or a longer number */
const alone = (code: string) => `(^|[^A-Za-z0-9_./-])${code}($|[^A-Za-z0-9_./-])`;

type Tx = PrismaClient | Prisma.TransactionClient;
/** Rewrite every text that names one of the old numbers. Returns, per column that changed, how many rows. */
async function rewriteReferences(tx: Tx, plan: Renumber[]): Promise<Record<string, number>> {
  const cols = await tx.$queryRaw<{ table_name: string; column_name: string; data_type: string; udt_name: string }[]>`
    select c.table_name, c.column_name, c.data_type, c.udt_name from information_schema.columns c join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'public' and t.table_type = 'BASE TABLE' and (c.data_type in ('text', 'character varying', 'jsonb', 'json') or (c.data_type = 'ARRAY' and c.udt_name = '_text')) order by 1, 2`;
  const any = `(^|[^A-Za-z0-9_./-])(${plan.map((p) => p.from).join("|")})($|[^A-Za-z0-9_./-])`;
  const changed: Record<string, number> = {};
  for (const c of cols) {
    const skip = SKIP[c.table_name];
    if (skip === "*" || skip?.includes(c.column_name)) continue;
    const T = `"${c.table_name}"`, C = `"${c.column_name}"`;
    const cast = c.data_type === "ARRAY" ? "::text[]" : c.data_type === "jsonb" ? "::jsonb" : c.data_type === "json" ? "::json" : "";
    const hit = await tx.$queryRawUnsafe<{ n: bigint }[]>(`select count(*) as n from ${T} where ${C}::text ~ $1`, any);
    if (!Number(hit[0]?.n ?? 0)) continue;
    let rows = 0;
    for (const p of plan) for (let pass = 0; pass < 2; pass++) { // twice: two numbers side by side share the sign between them
      rows += Number(await tx.$executeRawUnsafe(`update ${T} set ${C} = regexp_replace(${C}::text, $1, $2, 'g')${cast} where ${C}::text ~ $1`, alone(p.from), `\\1${p.to}\\2`));
    }
    changed[`${c.table_name}.${c.column_name}`] = rows;
  }
  return changed;
}

/**
 * Do it: numbers, kinds, every text that names an old number, the counters the next new file is numbered from — one
 * transaction, the MD only. Everyone signs in again afterwards (a session names the number it was opened under).
 */
export async function applyRenumber(input: { actorCode: string; silicon?: string[]; only?: string[] }): Promise<{ plan: Renumber[]; changed: Record<string, number>; actorNow: string }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const full = await renumberPlan(input.silicon ?? []);
  const plan = input.only ? full.filter((p) => input.only!.includes(p.from)) : full;
  if (!plan.length) return { plan, changed: {}, actorNow: actor.code };
  return prisma.$transaction(async (tx) => {
    for (const p of plan) await tx.employee.update({ where: { id: p.id }, data: { code: p.to, kind: p.kind, formerCode: p.from } });
    const changed = await rewriteReferences(tx, plan);
    // the counters: the next new file of a year takes the number after the highest one in use
    const all = await tx.employee.findMany({ select: { code: true } });
    const top = new Map<string, number>();
    for (const e of all) { const m = /^(EC|ES)(TH|VN|CN)(\d{2})(\d{3})$/.exec(e.code); if (m) { const k = `${m[1]}|${m[2]}|${m[3]}`; top.set(k, Math.max(top.get(k) ?? 0, Number(m[4]))); } }
    for (const [k, last] of top) {
      const [prefix, country, period] = k.split("|");
      const owner = await tx.legalEntity.findUnique({ where: { countryCode: country }, select: { id: true } });
      if (!owner) continue;
      const row = await tx.docSequence.findUnique({ where: { entityId_prefix_period: { entityId: owner.id, prefix, period } } });
      if (!row) await tx.docSequence.create({ data: { entityId: owner.id, prefix, period, last } });
      else if (row.last < last) await tx.docSequence.update({ where: { id: row.id }, data: { last } });
    }
    for (const p of plan) await audit(actor.id, "EMPLOYEE_RENUMBERED", p.to, { from: p.from, to: p.to, kind: p.kind }, tx);
    return { plan, changed, actorNow: plan.find((p) => p.id === actor.id)?.to ?? actor.code };
  }, { timeout: 600_000, maxWait: 20_000 });
}

/**
 * 碳基 ↔ 硅基 on one file (the MD only): the kind changes and with it the number — a person's file marked as an AI
 * becomes ESTH…, and back. Uses the same routine as the renumbering of 2026-12-12, for that one file.
 */
export async function setEmployeeKind(input: { code: string; kind: EmployeeKindCode; actorCode: string }): Promise<{ code: string; actorNow: string }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const e = await prisma.employee.findUniqueOrThrow({ where: { code: input.code } });
  if (e.kind === input.kind && kindOfEmployeeCode(e.code) === input.kind) return { code: e.code, actorNow: actor.code };
  if (e.id === actor.id && input.kind === "SILICON") throw new Error("KIND_NOT_YOURSELF"); // the MD signing this is a person
  await prisma.employee.update({ where: { id: e.id }, data: { kind: input.kind } });
  const r = await applyRenumber({ actorCode: actor.code, only: [e.code] });
  return { code: r.plan[0]?.to ?? e.code, actorNow: r.actorNow };
}
