/**
 * 下拉清单 (朱总 2026-12-28): short lists a form offers that are the company's own data — 运输方式 (the carriers and our own
 * vehicles) first. Kept in the database and edited by the MD, never written into the code: the repository is public.
 */
import { prisma } from "@/lib/db";
import { hasRole } from "@/lib/caps";
import { audit } from "@/server/audit";

export const PICK_KEYS = ["CARRIER"] as const;
export type PickKey = (typeof PICK_KEYS)[number];
const clean = (items: string[]) => [...new Set(items.map((x) => x.trim().slice(0, 40)).filter(Boolean))].slice(0, 30);

export async function pickList(key: PickKey): Promise<string[]> {
  const row = await prisma.pickList.findUnique({ where: { key } });
  return Array.isArray(row?.items) ? clean((row!.items as unknown[]).map(String)) : [];
}
export async function setPickList(input: { key: PickKey; items: string[]; actorCode: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!actor.active || !hasRole(actor, "MD")) throw new Error("MD_ONLY");
  if (!PICK_KEYS.includes(input.key)) throw new Error("PICK_LIST_UNKNOWN");
  const items = clean(input.items), was = await pickList(input.key);
  if (JSON.stringify(was) === JSON.stringify(items)) return items;
  await prisma.pickList.upsert({ where: { key: input.key }, create: { key: input.key, items, updatedBy: actor.code }, update: { items, updatedBy: actor.code } });
  await audit(actor.id, "PICK_LIST_SET", input.key, { was, now: items });
  return items;
}
