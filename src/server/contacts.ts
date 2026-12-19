/**
 * 客户的人，在表单上当场新增 (朱总 2026-12-19: 报修人、送修人 "要可以搜索和新增，并在后台加入到该客户的联系人中去";
 * "送修人应该是客户，不是我们自己人"). A drop-down that allows adding posts "new:<name>" for a person typed on the spot.
 */
import { prisma } from "@/lib/db";

/** The person's name as it goes on the paper; a name typed on the spot is added to the customer's contacts (once). */
export async function customerPersonName(customerId: string | null | undefined, raw: string | null | undefined): Promise<string | undefined> {
  const v = (raw ?? "").trim();
  if (!v) return undefined;
  if (!v.startsWith("new:")) return v;
  const name = v.slice(4).trim().slice(0, 80);
  if (!name) return undefined;
  if (customerId && !(await prisma.contact.findFirst({ where: { customerId, name: { equals: name, mode: "insensitive" } }, select: { id: true } }))) await prisma.contact.create({ data: { customerId, name } });
  return name;
}
