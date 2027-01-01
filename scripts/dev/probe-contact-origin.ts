/**
 * 联系人籍贯 against a real database (朱总 2027-01-01: 国家、省份/州、城市、县区 — 国家和省份必填).
 *   npx tsx scripts/dev/probe-contact-origin.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { callTool } from "../../src/server/agent-api";
import { addContact, updateContact } from "../../src/server/crm";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`CONTACT-ORIGIN FAIL: ${m}`); console.log("  ok  " + m); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  const bot = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, kind: "SILICON" } });
  const stamp = Date.now().toString().slice(-7);
  const mk = (n: string, siliconId?: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Origin ${stamp} ${n} Co., Ltd.`, siliconId } }));
  const c = await mk("A", bot.id), other = await mk("B");

  console.log("1. a contact written by hand names the country and the province");
  assert((await fails(() => addContact(c.code, { name: "Khun A" }))) === "CONTACT_ORIGIN_REQUIRED", "no 籍贯: refused");
  assert((await fails(() => addContact(c.code, { name: "Khun A", originCountry: "TH" }))) === "CONTACT_ORIGIN_REQUIRED", "a country without a province: refused");
  assert((await fails(() => addContact(c.code, { name: "Khun A", originProvince: "Rayong" }))) === "CONTACT_ORIGIN_REQUIRED", "a province without a country: refused");
  assert((await fails(() => addContact(c.code, { name: "Khun A", originCountry: "Atlantis", originProvince: "x" }))) === "CONTACT_ORIGIN_COUNTRY_UNKNOWN", "a country that is not on the list: refused");
  const a = await addContact(c.code, { name: "Khun A", phone: "081-000-0001", originCountry: "th", originProvince: " Rayong " });
  assert(a.originCountry === "TH" && a.originProvince === "Rayong" && a.originCity === null && a.originDistrict === null, "country and province are enough; city and district stay empty");
  const b = await addContact(c.code, { name: "王工", originCountry: "CN", originProvince: "湖南", originCity: "岳阳", originDistrict: "华容" });
  assert(b.originCity === "岳阳" && b.originDistrict === "华容", "all four are kept as written");

  console.log("2. a contact caught in passing has none yet — and gets it when its file is next saved");
  const quick = await prisma.contact.create({ data: { customerId: c.id, name: "Gate receiver", phone: "081-000-0002" } });
  assert((await fails(() => updateContact({ actorCode: md.code, customerCode: c.code, contactId: quick.id, phone: "081-000-0003" }))) === "CONTACT_ORIGIN_REQUIRED", "saving its file without the 籍贯 is refused");
  const u1 = await updateContact({ actorCode: md.code, customerCode: c.code, contactId: quick.id, phone: "081-000-0003", originCountry: "MM", originProvince: "Yangon" });
  let k = await prisma.contact.findUniqueOrThrow({ where: { id: quick.id } });
  assert(u1.changed.sort().join() === "originCountry,originProvince,phone" && k.originCountry === "MM" && k.phone === "081-000-0003", "with country and province it is saved");
  const u2 = await updateContact({ actorCode: md.code, customerCode: c.code, contactId: quick.id, title: "Store keeper" });
  k = await prisma.contact.findUniqueOrThrow({ where: { id: quick.id } });
  assert(u2.changed.join() === "title" && k.originProvince === "Yangon" && k.name === "Gate receiver", "afterwards one box changes alone; the rest stays");
  assert((await fails(() => updateContact({ actorCode: md.code, customerCode: c.code, contactId: quick.id, originProvince: "" }))) === "CONTACT_ORIGIN_REQUIRED", "the province cannot be emptied");
  assert((await fails(() => updateContact({ actorCode: md.code, customerCode: c.code, contactId: quick.id, name: " " }))) === "CONTACT_NAME_REQUIRED", "nor the name");
  assert((await fails(() => updateContact({ actorCode: md.code, customerCode: other.code, contactId: quick.id, title: "x" }))).startsWith("CONTACT_NOT_FOUND"), "a contact is changed under its own customer only");
  const log = await prisma.auditLog.findFirstOrThrow({ where: { action: "CONTACT_UPDATED", target: c.code }, orderBy: { at: "desc" } });
  assert(JSON.stringify(log.detail).includes("title") && !JSON.stringify(log.detail).includes("Store keeper"), "the audit log says which fields changed, not the person's details");

  console.log("3. a 硅基员工 on its own customer");
  const who = { id: bot.id, code: bot.code, role: bot.role, name: bot.name } as Parameters<typeof callTool>[0];
  assert((await fails(() => callTool(who, "add_contact", { customer: c.code, name: "Khun C", originCountry: "TH" }))) === "AGENT_MISSING_FIELD:originProvince", "the tool asks for country and province");
  const t = (await callTool(who, "add_contact", { customer: c.code, name: "Khun C", originCountry: "TH", originProvince: "Chonburi", originCity: "Si Racha" })) as { result: { contactId: string } };
  const g = (await callTool(who, "get_customer", { customer: c.code })) as { result: { contacts: { id: string; name: string; originCountry: string | null; originProvince: string | null }[] } };
  assert(g.result.contacts.some((x) => x.id === t.result.contactId && x.originProvince === "Chonburi"), "added, and get_customer reads the 籍贯 back with the contact's id");
  const t2 = (await callTool(who, "update_contact", { customer: c.code, contactId: t.result.contactId, originDistrict: "Bo Win" })) as { result: { changed: string[] } };
  assert(t2.result.changed.join() === "originDistrict", "update_contact changes what is sent");
  assert((await fails(() => callTool(who, "add_contact", { customer: other.code, name: "X", originCountry: "TH", originProvince: "Rayong" }))).startsWith("CUSTOMER_NOT_YOURS"), "not on another customer");
  console.log("CONTACT-ORIGIN OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
