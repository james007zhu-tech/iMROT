/**
 * CRM service: customers (CTH), plants, contacts, and the masked-by-default contact view.
 * New customers are created only from DBD / ภ.พ.20 / billing documents (files kept on the customer);
 * DBD data is stored with the record and fields a person changed afterwards are listed in `editedFields`.
 */
import { readOrigin } from "@/lib/origin";
import { can, hasRole } from "@/lib/caps";
import { actorWith } from "@/server/guard";
import { z } from "zod";
import { cleanBirthday } from "@/lib/notify";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { allocateNumber } from "@/lib/numbering-db";
import { hashPassword, verifyPassword } from "@/lib/password";
import { audit } from "@/server/audit";
import { isClosedStatus } from "@/server/dbd";

const Plant = z.object({ code: z.string().min(1), name: z.string().min(1), address: z.string().optional(), accessNotes: z.string().optional() });
const Contact = z.object({ name: z.string().min(1), title: z.string().optional(), plantCode: z.string().optional(), phone: z.string().optional(), lineId: z.string().optional(), email: z.string().optional(), portalLogin: z.string().optional(), portalPassword: z.string().optional(), birthday: z.string().optional(), originCountry: z.string().optional(), originProvince: z.string().optional(), originCity: z.string().optional(), originDistrict: z.string().optional() });
const File = z.object({ name: z.string(), url: z.string(), kind: z.string() });

export const CustomerInput = z.object({
  actorCode: z.string(),
  entityCode: z.string(),
  /** 海外客户 (国际贸易, 2026-11-10): no Thai tax ID or DBD record — the registration number is free text and optional. */
  overseas: z.boolean().default(false),
  taxId: z.string().default(""),
  branchCode: z.string().regex(/^\d{5}$/).default("00000"),
  nameLocal: z.string().default(""),
  name: z.string().min(1),
  shortName: z.string().optional(),
  phone: z.string().optional(),
  addressLocal: z.string().optional(),
  addressEn: z.string().optional(),
  billingAddress: z.string().optional(),
  registeredCapital: z.number().optional(),
  foundedAt: z.coerce.date().optional(),
  defaultCurrency: z.string().default("THB"),
  paymentTermDays: z.number().int().min(0).default(30),
  monthlyStatement: z.boolean().default(false),
  source: z.string().optional(),
  dbd: z.object({ status: z.string().optional(), fetchedAt: z.coerce.date(), data: z.unknown(), values: z.record(z.string()) }).optional(),
  files: z.array(File).default([]),
  plants: z.array(Plant).min(1, "at least one plant"),
  contacts: z.array(Contact).default([]),
}).superRefine((d, ctx) => {
  if (!d.overseas && !/^\d{13}$/.test(d.taxId)) ctx.addIssue({ code: "custom", path: ["taxId"], message: "tax ID must be 13 digits" });
  if (!d.overseas && !d.nameLocal.trim()) ctx.addIssue({ code: "custom", path: ["nameLocal"], message: "required" });
});

export async function createCustomer(input: z.input<typeof CustomerInput>) {
  await actorWith(input.actorCode, can.customers); // 新建、修改客户: MD, Sales (六角色)
  const d = CustomerInput.parse(input);
  if (isClosedStatus(d.dbd?.status)) throw new Error(`DBD_CLOSED:${d.dbd?.status}`);
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: d.actorCode } });
  if (!can.customers(actor)) throw new Error("NO_PERMISSION"); // 新建、修改客户: MD, Sales (六角色)
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { code: d.entityCode } });
  const dupe = d.taxId ? await prisma.customer.findFirst({ where: { taxId: d.taxId, branchCode: d.branchCode } }) : await prisma.customer.findFirst({ where: { name: { equals: d.name, mode: "insensitive" } } });
  if (dupe) throw new Error(`CUSTOMER_EXISTS:${dupe.code}:${dupe.name}`);
  // Which DBD-derived fields did a person change before saving?
  const edited = d.dbd ? Object.entries(d.dbd.values).filter(([k, v]) => (d as Record<string, unknown>)[k] !== undefined && String((d as Record<string, unknown>)[k]) !== v).map(([k]) => k) : [];
  const created = await prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: actor.code, entityId: entity.id });
    const c = await tx.customer.create({
      data: {
        salesId: hasRole(actor, "SALES") && !hasRole(actor, "MD") ? actor.id : undefined, // the Sales person who opens a customer is responsible for it
        code, entityId: entity.id, name: d.name, nameLocal: d.nameLocal || (d.overseas ? null : d.name), taxId: d.taxId || null, branchCode: d.overseas ? null : d.branchCode, phone: d.phone,
        addressLocal: d.addressLocal, addressEn: d.addressEn, billingAddress: d.billingAddress, registeredCapital: d.registeredCapital, foundedAt: d.foundedAt,
        defaultCurrency: d.defaultCurrency, paymentTermDays: d.paymentTermDays, monthlyStatement: d.monthlyStatement,
        notes: [d.overseas ? "overseas customer" : "", d.shortName ? `short: ${d.shortName}` : "", d.source ? `source: ${d.source}` : ""].filter(Boolean).join("\n") || undefined,
        dbdStatus: d.dbd?.status, dbdFetchedAt: d.dbd?.fetchedAt, dbdData: d.dbd?.data as Prisma.InputJsonValue | undefined, editedFields: edited.length ? edited : undefined,
        files: d.files as Prisma.InputJsonValue,
      },
    });
    const plants = new Map<string, string>();
    for (const p of d.plants) plants.set(p.code, (await tx.plant.create({ data: { customerId: c.id, code: p.code, name: p.name, address: p.address, accessNotes: p.accessNotes } })).id);
    for (const k of d.contacts) {
      const origin = readOrigin(k, false); // the form asks for it (country + province); a programme that opens a customer may not know it yet
      if (!origin.ok) throw new Error(origin.error);
      await tx.contact.create({ data: { ...origin.data, customerId: c.id, plantId: k.plantCode ? plants.get(k.plantCode) : undefined, name: k.name, title: k.title, phone: k.phone, lineId: k.lineId, email: k.email, portalLogin: k.portalLogin || undefined, portalPasswordHash: k.portalLogin && k.portalPassword ? hashPassword(k.portalPassword) : undefined } });
    }
    await audit(actor.id, "CUSTOMER_CREATE", code, { taxId: d.taxId, dbd: !!d.dbd, edited }, tx);
    return c;
  });
  // 一个税号查全: whatever the form or the assistant left empty (address in English, phone, billing address) is looked
  // up from the tax ID after the save, without making the person wait for it
  if (!d.overseas && (!d.addressLocal || !d.addressEn || !d.phone || !d.billingAddress))
    void import("@/server/company-lookup").then((m) => m.completeCustomer(created.code, actor.id)).catch((e) => console.warn(`[crm] completing ${created.code}: ${(e as Error).message}`));
  return created;
}

/**
 * 修改客户档案 (硅基员工反馈 2026-12-20 #3 / 23:47): the words of a customer's file — names, tax number and branch,
 * addresses, phone, short name, notes. Only what is sent changes; an empty string clears an optional word. Who: the MD
 * and Sales; a 硅基 KAM only for the customers given to it. A Thai tax number must pass its check and may not be another
 * customer's (same number and branch). Every change is audited with what it was before.
 */
const EDITABLE = ["name", "nameLocal", "shortName", "taxId", "branchCode", "addressEn", "addressLocal", "billingAddress", "phone", "notes"] as const;
export async function updateCustomer(input: { actorCode: string; code: string } & Partial<Record<(typeof EDITABLE)[number], string | null>>) {
  const actor = await actorWith(input.actorCode, can.customers);
  const c = await prisma.customer.findUnique({ where: { code: input.code } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.code}`);
  const { isSiliconKam } = await import("@/server/scope");
  if ((await isSiliconKam(actor)) && c.siliconId !== actor.id) throw new Error(`CUSTOMER_NOT_YOURS:${c.code}`);
  const data: Record<string, string | null> = {};
  for (const k of EDITABLE) { if (input[k] === undefined) continue; const v = input[k] == null ? "" : String(input[k]).trim(); data[k] = v || null; }
  if ("name" in data && !data.name) throw new Error("CUSTOMER_NAME_REQUIRED");
  if (data.taxId) { data.taxId = data.taxId.replace(/[\s-]/g, ""); const { isThaiTaxId } = await import("@/server/dbd"); if (/^\d{13}$/.test(data.taxId) && !isThaiTaxId(data.taxId)) throw new Error(`TAX_ID_BAD:${data.taxId}`); }
  if (data.branchCode && !/^\d{5}$/.test(data.branchCode)) throw new Error(`BRANCH_CODE_BAD:${data.branchCode}`);
  const taxId = "taxId" in data ? data.taxId : c.taxId, branch = "branchCode" in data ? data.branchCode : c.branchCode;
  if (taxId && ("taxId" in data || "branchCode" in data)) { const dupe = await prisma.customer.findFirst({ where: { id: { not: c.id }, taxId, branchCode: branch } }); if (dupe) throw new Error(`CUSTOMER_EXISTS:${dupe.code}:${dupe.name}`); }
  const changes = Object.fromEntries(Object.entries(data).filter(([k, v]) => ((c as Record<string, unknown>)[k] ?? null) !== v).map(([k, v]) => [k, [(c as Record<string, unknown>)[k] ?? null, v]]));
  if (!Object.keys(changes).length) return { customer: c, changes };
  const saved = await prisma.customer.update({ where: { id: c.id }, data: Object.fromEntries(Object.keys(changes).map((k) => [k, data[k]])) });
  await prisma.auditLog.create({ data: { actorId: actor.id, action: "CUSTOMER_UPDATED", target: c.code, detail: { changes } as Prisma.InputJsonValue } });
  return { customer: saved, changes };
}
/**
 * 账期 (朱总 2026-12-22 "客户的账期在哪里修改？我改不动"): until now it was set when the customer was created and never again.
 * The MD or finance changes the days and whether the customer is on a monthly statement; every change is audited with
 * the old and the new value. It is the term NEW quotes and invoices start from — an invoice already issued keeps its due date.
 */
export async function setCustomerTerms(input: { actorCode: string; code: string; paymentTermDays: number; monthlyStatement?: boolean }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "FINANCE")) throw new Error("NO_PERMISSION");
  const days = Number(input.paymentTermDays);
  if (!Number.isInteger(days) || days < 0 || days > 365) throw new Error("TERM_DAYS_BAD");
  const c = await prisma.customer.findUnique({ where: { code: input.code } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.code}`);
  const monthly = input.monthlyStatement ?? c.monthlyStatement;
  const changes: Record<string, [unknown, unknown]> = {};
  if (c.paymentTermDays !== days) changes.paymentTermDays = [c.paymentTermDays, days];
  if (c.monthlyStatement !== monthly) changes.monthlyStatement = [c.monthlyStatement, monthly];
  if (!Object.keys(changes).length) return { customer: c, changes };
  const saved = await prisma.customer.update({ where: { id: c.id }, data: { paymentTermDays: days, monthlyStatement: monthly } });
  await prisma.auditLog.create({ data: { actorId: actor.id, action: "CUSTOMER_TERMS", target: c.code, detail: { changes } as Prisma.InputJsonValue } });
  return { customer: saved, changes };
}
/**
 * 账期申请 (朱总 2026-12-30, ruling E: "碳基销售提出，MD批准"). A salesperson — a person, not a 硅基员工 — asks for a customer's
 * payment term to be changed, with the reason; the MD says yes or no on the customer's page. Nothing changes until the
 * MD's yes (which goes through `setCustomerTerms`, so it is audited like every change of terms). The MD and finance
 * still change terms directly as before (12-22).
 */
export interface TermAsk { by: string; byName: string; at: string; days: number; from: number; reason: string }
export async function askCustomerTerm(input: { actorCode: string; code: string; days: number; reason: string }): Promise<{ code: string; state: "ASKED"; days: number }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "SALES")) throw new Error("NO_PERMISSION");
  if (actor.kind !== "CARBON") throw new Error("TERM_ASK_PEOPLE_ONLY");
  const days = Number(input.days), reason = input.reason?.trim() ?? "";
  if (!Number.isInteger(days) || days < 0 || days > 365) throw new Error("TERM_DAYS_BAD");
  if (reason.length < 4) throw new Error("TERM_ASK_REASON_REQUIRED");
  const c = await prisma.customer.findUnique({ where: { code: input.code } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.code}`);
  if (c.paymentTermDays === days) throw new Error("TERM_ASK_SAME");
  const ask: TermAsk = { by: actor.code, byName: actor.name, at: new Date().toISOString(), days, from: c.paymentTermDays, reason: reason.slice(0, 500) };
  await prisma.$transaction([
    prisma.customer.update({ where: { id: c.id }, data: { termAsk: ask as unknown as Prisma.InputJsonValue } }),
    prisma.auditLog.create({ data: { actorId: actor.id, action: "CUSTOMER_TERMS_ASKED", target: c.code, detail: { from: c.paymentTermDays, to: days, reason: ask.reason } as Prisma.InputJsonValue } }),
  ]);
  return { code: c.code, state: "ASKED", days };
}
export async function decideCustomerTerm(input: { actorCode: string; code: string; approve: boolean }): Promise<{ code: string; state: "APPROVED" | "REFUSED"; days: number }> {
  const md = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(md, "MD")) throw new Error("TERM_ASK_MD_ONLY");
  const c = await prisma.customer.findUnique({ where: { code: input.code } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.code}`);
  const ask = c.termAsk as TermAsk | null;
  if (!ask) throw new Error(`TERM_ASK_NONE:${c.code}`);
  if (input.approve) await setCustomerTerms({ actorCode: md.code, code: c.code, paymentTermDays: ask.days });
  await prisma.$transaction([
    prisma.customer.update({ where: { id: c.id }, data: { termAsk: Prisma.DbNull } }),
    prisma.auditLog.create({ data: { actorId: md.id, action: input.approve ? "CUSTOMER_TERMS_ASK_APPROVED" : "CUSTOMER_TERMS_ASK_REFUSED", target: c.code, detail: { askedBy: ask.by, from: ask.from, to: ask.days, reason: ask.reason } as Prisma.InputJsonValue } }),
  ]);
  return { code: c.code, state: input.approve ? "APPROVED" : "REFUSED", days: input.approve ? ask.days : c.paymentTermDays };
}
/** Customers whose change of terms waits for the MD. */
export async function termAsksWaiting(): Promise<{ code: string; name: string; ask: TermAsk }[]> {
  const rows = await prisma.customer.findMany({ where: { NOT: { termAsk: { equals: Prisma.DbNull } } }, select: { code: true, name: true, shortName: true, termAsk: true }, take: 50 });
  return rows.filter((r) => r.termAsk).map((r) => ({ code: r.code, name: r.shortName || r.name, ask: r.termAsk as unknown as TermAsk }));
}
/** 新增工厂 / 厂区 to a customer: the next free code (P1, P2 …) when none is given; the same name twice is refused. Same people as updateCustomer. */
export async function addPlantFor(input: { actorCode: string; code: string; name: string; plantCode?: string; address?: string; accessNotes?: string }) {
  const actor = await actorWith(input.actorCode, can.customers);
  const c = await prisma.customer.findUnique({ where: { code: input.code }, include: { plants: true } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.code}`);
  const { isSiliconKam } = await import("@/server/scope");
  if ((await isSiliconKam(actor)) && c.siliconId !== actor.id) throw new Error(`CUSTOMER_NOT_YOURS:${c.code}`);
  const name = input.name.trim(); if (!name) throw new Error("PLANT_NAME_REQUIRED");
  if (c.plants.some((p) => p.name.trim().toLowerCase() === name.toLowerCase())) throw new Error(`PLANT_EXISTS:${name}`);
  let code = input.plantCode?.trim().toUpperCase() ?? "";
  if (code && c.plants.some((p) => p.code.toUpperCase() === code)) throw new Error(`PLANT_EXISTS:${code}`);
  if (!code) { let n = c.plants.length + 1; while (c.plants.some((p) => p.code.toUpperCase() === `P${n}`)) n++; code = `P${n}`; }
  const p = await prisma.plant.create({ data: { customerId: c.id, code, name, address: input.address?.trim() || null, accessNotes: input.accessNotes?.trim() || null } });
  await prisma.auditLog.create({ data: { actorId: actor.id, action: "PLANT_ADDED", target: `${c.code}/${code}`, detail: { name, address: p.address } } });
  return p;
}

/**
 * 分厂整理 (朱总 2026-12-25: "P1～P4 分别对应一分厂到四分厂；P5 为摩胎部，整合其他的什么摩太事业部之类的混乱说法；P6 为炼胶车间；
 * P7 动力分厂；P8 为后整理车间"). Plants typed in at intake pile up under invented names and codes; this writes the
 * customer's whole plant list as it should be, in one transaction. Every plant of the new list says which present
 * plant(s) it comes `from` (by present code): the first one's record is kept and re-coded / renamed, the machines,
 * contacts, orders and delivery notes of the others move into it and those emptied duplicates are removed; a plant
 * with no `from` is new. **Every present plant must be accounted for** — one left out is refused, never dropped or
 * silently overwritten. MD only. Audited `PLANT_LAYOUT_SET` with the list before and after and what moved.
 */
export async function arrangePlants(input: { actorCode: string; customerCode: string; plants: { code: string; name: string; from?: string[] }[] }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD")) throw new Error("NO_PERMISSION");
  const c = await prisma.customer.findUnique({ where: { code: input.customerCode }, include: { plants: { include: { _count: { select: { assets: true, contacts: true, serviceOrders: true } } } } } });
  if (!c) throw new Error(`CUSTOMER_NOT_FOUND:${input.customerCode}`);
  const want = input.plants.map((p) => ({ code: p.code.trim().toUpperCase(), name: p.name.trim().replace(/\s+/g, " "), from: (p.from ?? []).map((x) => x.trim().toUpperCase()) }));
  const bad = want.find((p) => !p.code || !p.name); if (bad) throw new Error(`INVALID_INPUT:plant ${bad.code || bad.name}`);
  const twice = (xs: string[]) => xs.find((x, i) => xs.indexOf(x) !== i);
  const dupCode = twice(want.map((p) => p.code)), dupName = twice(want.map((p) => p.name.toLowerCase())), dupFrom = twice(want.flatMap((p) => p.from));
  if (dupCode || dupName) throw new Error(`PLANT_EXISTS:${dupCode ?? dupName}`);
  if (dupFrom) throw new Error(`PLANT_USED_TWICE:${dupFrom}`);
  const now = new Map(c.plants.map((p) => [p.code.toUpperCase(), p]));
  const unknown = want.flatMap((p) => p.from).find((x) => !now.has(x)); if (unknown) throw new Error(`PLANT_NOT_FOUND:${unknown}`);
  const left = [...now.keys()].filter((code) => !want.some((p) => p.from.includes(code)));
  if (left.length) throw new Error(`PLANT_LEFT_OUT:${left.sort().join(", ")}`);
  const before = c.plants.map((p) => ({ code: p.code, name: p.name, assets: p._count.assets, contacts: p._count.contacts, orders: p._count.serviceOrders })).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
  const moved: { from: string; into: string; assets: number; contacts: number; orders: number; deliveryNotes: number }[] = [];
  await prisma.$transaction(async (tx) => {
    const keep = new Map<string, string>(); // new code → the record that carries it
    for (const p of want) {
      const [first, ...rest] = p.from.map((x) => now.get(x)!);
      for (const r of rest) {
        const [assets, contacts, orders, deliveryNotes] = [await tx.asset.updateMany({ where: { plantId: r.id }, data: { plantId: first.id } }), await tx.contact.updateMany({ where: { plantId: r.id }, data: { plantId: first.id } }),
          await tx.serviceOrder.updateMany({ where: { plantId: r.id }, data: { plantId: first.id } }), await tx.deliveryNote.updateMany({ where: { plantId: r.id }, data: { plantId: first.id } })];
        moved.push({ from: `${r.code} ${r.name}`, into: `${p.code} ${p.name}`, assets: assets.count, contacts: contacts.count, orders: orders.count, deliveryNotes: deliveryNotes.count });
        await tx.plant.delete({ where: { id: r.id } });
      }
      if (first) { keep.set(p.code, first.id); await tx.plant.update({ where: { id: first.id }, data: { code: `~${first.id}` } }); } // out of the way first: P5 and P7 may be swapping codes
    }
    for (const p of want) {
      const id = keep.get(p.code);
      if (id) await tx.plant.update({ where: { id }, data: { code: p.code, name: p.name } });
      else await tx.plant.create({ data: { customerId: c.id, code: p.code, name: p.name } });
    }
    const after = (await tx.plant.findMany({ where: { customerId: c.id }, include: { _count: { select: { assets: true } } } })).map((p) => ({ code: p.code, name: p.name, assets: p._count.assets })).sort((a, b) => a.code.localeCompare(b.code, "en", { numeric: true }));
    await audit(actor.id, "PLANT_LAYOUT_SET", c.code, { before, after, moved }, tx);
  }, { timeout: 60_000 });
  return { moved, plants: await prisma.plant.findMany({ where: { customerId: c.id }, select: { code: true, name: true, _count: { select: { assets: true } } }, orderBy: { code: "asc" } }) };
}

export async function addPlant(customerCode: string, p: z.input<typeof Plant>) {
  const c = await prisma.customer.findUniqueOrThrow({ where: { code: customerCode } });
  return prisma.plant.create({ data: { customerId: c.id, ...Plant.parse(p) } });
}

export async function addContact(customerCode: string, k: z.input<typeof Contact>) {
  const c = await prisma.customer.findUniqueOrThrow({ where: { code: customerCode }, include: { plants: true } });
  const d = Contact.parse(k);
  // 籍贯 (朱总 2027-01-01): a contact's file written by hand names the country and the province the person comes from
  const origin = readOrigin(d);
  if (!origin.ok) throw new Error(origin.error);
  return prisma.contact.create({ data: { ...origin.data, customerId: c.id, plantId: c.plants.find((p) => p.code === d.plantCode)?.id, name: d.name, title: d.title, phone: d.phone, lineId: d.lineId, email: d.email, birthday: cleanBirthday(d.birthday), portalLogin: d.portalLogin || undefined, portalPasswordHash: d.portalLogin && d.portalPassword ? hashPassword(d.portalPassword) : undefined } });
}

/**
 * 改联系人资料 (朱总 2027-01-01, with the 籍贯; also #5 of the 硅基员工's list of 12-30: a contact could be added but never put
 * right). Name, title, plant, phone, LINE, e-mail, birthday and the 籍贯 — only what is sent changes, except the 籍贯,
 * whose country and province every saved file must carry. The portal login and password are not touched here. Which
 * fields changed is in the audit log (not their values: a contact's details are masked data).
 */
export async function updateContact(input: { actorCode: string; customerCode: string; contactId: string; name?: string; title?: string; plantCode?: string; phone?: string; lineId?: string; email?: string; birthday?: string; originCountry?: string; originProvince?: string; originCity?: string; originDistrict?: string }) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  const k = await prisma.contact.findFirst({ where: { id: input.contactId, customer: { code: input.customerCode } }, include: { customer: { select: { code: true, plants: { select: { id: true, code: true } } } } } });
  if (!k) throw new Error(`CONTACT_NOT_FOUND:${input.contactId}`);
  const t = (v: string | undefined) => (v === undefined ? undefined : v.trim() || null);
  const name = t(input.name);
  if (name === null) throw new Error("CONTACT_NAME_REQUIRED");
  const origin = readOrigin({ originCountry: input.originCountry ?? k.originCountry, originProvince: input.originProvince ?? k.originProvince, originCity: input.originCity ?? k.originCity, originDistrict: input.originDistrict ?? k.originDistrict });
  if (!origin.ok) throw new Error(origin.error);
  let plantId: string | null | undefined;
  if (input.plantCode !== undefined) { const code = input.plantCode.trim(); plantId = code ? k.customer.plants.find((p) => p.code === code)?.id : null; if (code && !plantId) throw new Error(`PLANT_NOT_FOUND:${code}`); }
  const data = { ...(name ? { name } : {}), ...(input.title !== undefined ? { title: t(input.title) } : {}), ...(plantId !== undefined ? { plantId } : {}), ...(input.phone !== undefined ? { phone: t(input.phone) } : {}), ...(input.lineId !== undefined ? { lineId: t(input.lineId) } : {}), ...(input.email !== undefined ? { email: t(input.email) } : {}), ...(input.birthday !== undefined ? { birthday: cleanBirthday(input.birthday) ?? null } : {}), ...origin.data };
  const before: Record<string, unknown> = {}, after: Record<string, unknown> = {};
  for (const [f, v] of Object.entries(data)) if ((k as unknown as Record<string, unknown>)[f] !== v) { before[f] = (k as unknown as Record<string, unknown>)[f] ?? null; after[f] = v; }
  if (!Object.keys(after).length) return { id: k.id, changed: [] as string[] };
  await prisma.$transaction([prisma.contact.update({ where: { id: k.id }, data }), prisma.auditLog.create({ data: { actorId: actor.id, action: "CONTACT_UPDATED", target: k.customer.code, detail: { contact: k.id, fields: Object.keys(after) } as Prisma.InputJsonValue } })]);
  return { id: k.id, changed: Object.keys(after) };
}

/** Reset a portal contact's password (used by the trial-account script; audited). */
export async function setPortalPassword(actorCode: string, portalLogin: string, password: string) {
  if (password.length < 6) throw new Error("password must be at least 6 characters");
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  const c = await prisma.contact.update({ where: { portalLogin }, data: { portalPasswordHash: hashPassword(password) }, include: { customer: true } });
  await audit(actor.id, "PORTAL_PASSWORD_RESET", c.customer.code, { portalLogin });
  return c;
}

/** Re-enter the password to see a customer's contacts in full; every reveal is audited. */
export async function authorizeReveal(actorCode: string, password: string, customerCode: string) {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: actorCode } });
  if (!verifyPassword(password, actor.passwordHash)) throw new Error("WRONG_PASSWORD");
  await audit(actor.id, "CONTACT_REVEAL", customerCode, {});
}

/**
 * 客户的三份文件 (朱总 2026-12-03 "客户的信息的首页必须得有一个地方放着这三份文件的 PDF 或者图片版本"): the company
 * certificate (DBD), the VAT registration (ภ.พ.20) and the first page of the bank book each have their place on the
 * customer's page; a paper is added to its place at any time by who looks after the customer, and one that stands in
 * the wrong place is moved. Papers are never removed. Kept in Customer.files [{name, url, kind}].
 */
export const CUSTOMER_PAPERS = ["DBD", "PP20", "BANK_BOOK"] as const;
const PAPER_KINDS = [...CUSTOMER_PAPERS, "BILLING", "OTHER"];
type Paper = { name: string; url: string; kind: string };
async function paperActor(code: string, actorCode: string) {
  const actor = await actorWith(actorCode, can.customers);
  const { ownCustomers } = await import("@/server/scope");
  const c = await prisma.customer.findFirst({ where: { AND: [{ code }, await ownCustomers(actor)] }, select: { id: true, code: true, files: true } });
  if (!c) throw new Error("NO_PERMISSION");
  return { actor, c, files: ((c.files as Paper[] | null) ?? []) };
}
export async function addCustomerFiles(input: { code: string; actorCode: string; kind: string; files: { name: string; url: string }[] }) {
  if (!PAPER_KINDS.includes(input.kind)) throw new Error("PAPER_KIND");
  const { actor, c, files } = await paperActor(input.code, input.actorCode);
  const fresh = input.files.filter((f) => /^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(f.url) && !files.some((x) => x.url === f.url)).map((f) => ({ name: f.name, url: f.url, kind: input.kind }));
  if (!fresh.length) throw new Error("PAPER_NEEDS_FILE");
  await prisma.$transaction(async (tx) => {
    await tx.customer.update({ where: { id: c.id }, data: { files: [...files, ...fresh] as Prisma.InputJsonValue } });
    await audit(actor.id, "CUSTOMER_FILE_ADD", c.code, { kind: input.kind, files: fresh.map((f) => f.name) }, tx);
  });
  return fresh.length;
}
export async function moveCustomerFile(input: { code: string; actorCode: string; url: string; kind: string }) {
  if (!PAPER_KINDS.includes(input.kind)) throw new Error("PAPER_KIND");
  const { actor, c, files } = await paperActor(input.code, input.actorCode);
  const f = files.find((x) => x.url === input.url);
  if (!f) throw new Error("PAPER_NOT_FOUND");
  if (f.kind === input.kind) return;
  await prisma.$transaction(async (tx) => {
    await tx.customer.update({ where: { id: c.id }, data: { files: files.map((x) => (x.url === input.url ? { ...x, kind: input.kind } : x)) as Prisma.InputJsonValue } });
    await audit(actor.id, "CUSTOMER_FILE_MOVE", c.code, { file: f.name, from: f.kind, to: input.kind }, tx);
  });
}


/**
 * 在收货时当场建客户 (流程简化 §2.1, 朱总 2026-12-19: "没有 CTH：在 ERTH 页面内新建 CTH（最少填：公司名、税号可后补），建完回到 ERTH
 * 继续"). Only the name is needed; the record says it was opened at intake so that Sales completes it (tax ID, address,
 * contacts) on the customer page. A customer of the same name is used instead of a second one. MD, Sales, Engineer.
 */
/**
 * 工厂 / 车间不在名单里：当场加 (朱总 2026-12-19: "这里需要可以添加，这台设备是属于炼胶的"). The plant drop-down posts
 * "new:<name>" for a workshop typed on the spot; it is added to that customer with the next free P-number. The same
 * name is never added twice. Whoever may file a machine may add its workshop (engineer, Sales, MD).
 */
export async function plantAtIntake(input: { actorCode: string; customerId: string; value?: string | null }): Promise<string | undefined> {
  const v = (input.value ?? "").trim();
  if (!v.startsWith("new:")) return v || undefined;
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const name = v.slice(4).trim().replace(/\s+/g, " ").slice(0, 80);
  if (!name || !input.customerId) throw new Error("INVALID_INPUT:plant");
  const plants = await prisma.plant.findMany({ where: { customerId: input.customerId }, select: { id: true, code: true, name: true } });
  const same = plants.find((p) => p.name.trim().toLowerCase() === name.toLowerCase() || `${p.code} ${p.name}`.trim().toLowerCase() === name.toLowerCase());
  if (same) return same.id;
  const n = Math.max(0, ...plants.map((p) => Number(/^P(\d+)$/i.exec(p.code)?.[1] ?? 0))) + 1;
  const made = await prisma.plant.create({ data: { customerId: input.customerId, code: `P${n}`, name } });
  await audit(actor.id, "PLANT_CREATE", `${made.code} ${name}`, { customerId: input.customerId, atIntake: true });
  return made.id;
}

export async function createCustomerAtIntake(input: { actorCode: string; name: string }): Promise<{ id: string; code: string; name: string; existed: boolean }> {
  const actor = await prisma.employee.findUniqueOrThrow({ where: { code: input.actorCode } });
  if (!hasRole(actor, "MD", "SALES", "ENGINEER")) throw new Error("NO_PERMISSION");
  const name = input.name.trim().replace(/\s+/g, " ").slice(0, 160);
  if (name.length < 2) throw new Error("INVALID_INPUT:customerName");
  const same = await prisma.customer.findFirst({ where: { OR: [{ name: { equals: name, mode: "insensitive" } }, { nameLocal: { equals: name, mode: "insensitive" } }] }, select: { id: true, code: true, name: true } });
  if (same) return { ...same, existed: true };
  return prisma.$transaction(async (tx) => {
    const code = await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: actor.code, entityId: actor.entityId });
    const c = await tx.customer.create({ data: { code, entityId: actor.entityId, name, nameLocal: name, salesId: hasRole(actor, "SALES") && !hasRole(actor, "MD") ? actor.id : undefined, notes: "opened at intake (ERTH) — tax ID, address and contacts to be completed", files: [] } });
    await audit(actor.id, "CUSTOMER_CREATE", code, { atIntake: true }, tx);
    return { id: c.id, code: c.code, name: c.name, existed: false };
  });
}
