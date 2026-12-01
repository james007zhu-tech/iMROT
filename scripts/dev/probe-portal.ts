/**
 * 长期客户门户, first part (朱总 2026-12-02) against a real database: a customer's door and sign-in names, accounts that
 * act for two companies, the one-time link by which a person sets their own password, and who may open an account.
 * Invented customers only.   npx tsx scripts/dev/probe-portal.ts
 */
import { prisma } from "../../src/lib/db";
import { allocateNumber } from "../../src/lib/numbering-db";
import { companyOfOrderNo } from "../../src/lib/portal";
import { verifyPassword } from "../../src/lib/password";
import { acceptPortalInvite, closePortalAccount, inviteOf, openPortalAccount, portalCompanies, setPortalEntry } from "../../src/server/portal";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`PORTAL FAIL: ${m}`); console.log("  ok  " + m); };
const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const sales = await prisma.employee.findFirstOrThrow({ where: { role: "SALES", active: true, extraRoles: { isEmpty: true } } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, extraRoles: { isEmpty: true } } });
  const stamp = Date.now().toString().slice(-6);
  const letters = [...stamp].map((d) => "ABCDEFGHIJ"[Number(d)]).join("").slice(-3), prefix = `P${letters}`, slug = `probe-${stamp}`;
  const mk = (name: string, salesId?: string) => prisma.$transaction(async (tx) => tx.customer.create({ data: { code: await allocateNumber(tx, { prefix: "C", createdByEmployeeCode: md.code, entityId: md.entityId }), entityId: md.entityId, name: `Probe Portal ${name} ${stamp} Co., Ltd.`, branchCode: "00000", salesId } }));
  const head = await mk("Head", sales.id), sister = await mk("Sister"), other = await mk("Other");
  const k1 = await prisma.contact.create({ data: { customerId: head.id, name: "Buyer One" } }), k2 = await prisma.contact.create({ data: { customerId: head.id, name: "Buyer Two" } }), k9 = await prisma.contact.create({ data: { customerId: sister.id, name: "Sister Person" } });

  console.log("入口");
  assert((await refused(() => setPortalEntry({ customerCode: head.code, actorCode: sales.code, slug }))) === "NO_PERMISSION", "入口只有朱总能设");
  assert((await refused(() => setPortalEntry({ customerCode: head.code, actorCode: md.code, slug: "Ding Heng" }))) === "PORTAL_SLUG_BAD" && (await refused(() => setPortalEntry({ customerCode: head.code, actorCode: md.code, slug: "login" }))) === "PORTAL_SLUG_BAD" && (await refused(() => setPortalEntry({ customerCode: head.code, actorCode: md.code, prefix: "toolong" }))) === "PORTAL_PREFIX_BAD", "入口名、前缀不合规矩的拒绝（系统自己的页面名也不能用）");
  await setPortalEntry({ customerCode: head.code, actorCode: md.code, slug, prefix, poPrefixes: ["213", " 213 ", ""] });
  await setPortalEntry({ customerCode: sister.code, actorCode: md.code, withCode: head.code, poPrefixes: ["212"] });
  assert((await refused(() => setPortalEntry({ customerCode: other.code, actorCode: md.code, slug }))) === "PORTAL_SLUG_TAKEN" && (await refused(() => setPortalEntry({ customerCode: other.code, actorCode: md.code, prefix }))) === "PORTAL_PREFIX_TAKEN", "入口名和前缀一家客户一个");
  assert((await refused(() => setPortalEntry({ customerCode: other.code, actorCode: md.code, withCode: sister.code }))) === "PORTAL_WITH_CHAIN" && (await refused(() => setPortalEntry({ customerCode: head.code, actorCode: md.code, slug, prefix, withCode: other.code }))) === "PORTAL_WITH_CHAIN", "代办只有一层：被代办的公司不再代办别家，有自己入口的公司不由别家代办");
  const group = await portalCompanies(head.id);
  assert(group.length === 2 && (await portalCompanies(sister.id)).length === 1 && (await portalCompanies(other.id)).length === 1, "这家客户的账号看得到两家公司；另一家的账号只看自己；无关客户看不到");
  assert(companyOfOrderNo("2130004417", group)?.id === head.id && companyOfOrderNo("2120001986", group)?.id === sister.id && companyOfOrderNo("4500000001", group) === null, "订单号 213… 是这家，212… 是代办的那家，其他前缀不认");

  console.log("开账号");
  const kx = await prisma.contact.create({ data: { customerId: other.id, name: "X" } });
  assert((await refused(() => openPortalAccount({ contactId: k1.id, actorCode: eng.code }))) === "NO_PERMISSION", "工程师不能开门户账号");
  const a1 = await openPortalAccount({ contactId: k1.id, actorCode: sales.code }), a2 = await openPortalAccount({ contactId: k2.id, actorCode: md.code });
  assert(a1.login === `${prefix}TH01` && a2.login === `${prefix}TH02` && a1.token.length >= 30 && a1.token !== a2.token, `登录名按顺序排：${a1.login}、${a2.login}；负责这家客户的销售和朱总都能开`);
  assert((await refused(() => openPortalAccount({ contactId: k9.id, actorCode: md.code }))) === "PORTAL_WITH_HAS_NO_DOOR" && (await refused(() => openPortalAccount({ contactId: kx.id, actorCode: md.code }))) === "PORTAL_PREFIX_MISSING", "被代办的公司不单独开账号；没设前缀的客户先设前缀");
  const row = await prisma.contact.findUniqueOrThrow({ where: { id: k1.id } });
  assert(row.portalPasswordHash === null && row.portalInviteHash && row.portalInviteHash !== a1.token && !JSON.stringify(row).includes(a1.token), "库里没有密码，链接只存了哈希");

  console.log("对方自己设密码");
  assert((await inviteOf(a1.token))?.portalLogin === a1.login && (await inviteOf("nonsense")) === null, "链接认得出是谁的账号；乱写的链接不认");
  assert((await refused(() => acceptPortalInvite(a1.token, "short1"))) === "PW_SHORT" && (await refused(() => acceptPortalInvite(a1.token, "onlyletters"))) === "PW_SIMPLE" && (await refused(() => acceptPortalInvite(a1.token, `${a1.login.toLowerCase()}9x`))) === "PW_HAS_LOGIN", "太短、没有数字、包含登录名的密码不收");
  await acceptPortalInvite(a1.token, "kiln-Blue-42");
  const set = await prisma.contact.findUniqueOrThrow({ where: { id: k1.id } });
  assert(verifyPassword("kiln-Blue-42", set.portalPasswordHash) && set.portalInviteHash === null, "密码设好，能登录");
  assert((await refused(() => acceptPortalInvite(a1.token, "another-Pass-9"))) === "PORTAL_LINK_DEAD", "链接只能用一次");
  await prisma.contact.update({ where: { id: k2.id }, data: { portalInviteUntil: new Date(Date.now() - 1000) } });
  assert((await refused(() => acceptPortalInvite(a2.token, "kiln-Blue-43"))) === "PORTAL_LINK_DEAD", "过期的链接不能用");

  console.log("重发和停用");
  const again = await openPortalAccount({ contactId: k1.id, actorCode: md.code });
  const reset = await prisma.contact.findUniqueOrThrow({ where: { id: k1.id } });
  assert(again.login === a1.login && again.token !== a1.token && reset.portalPasswordHash === null, "重发首次登录链接：登录名不变，旧密码作废，等对方重新设");
  await acceptPortalInvite(again.token, "kiln-Blue-44");
  await closePortalAccount({ contactId: k1.id, actorCode: sales.code });
  const closed = await prisma.contact.findUniqueOrThrow({ where: { id: k1.id } });
  assert(closed.portalLogin === a1.login && closed.portalPasswordHash === null && closed.portalInviteHash === null, "停用：登录名留在联系人上，门打不开了");
  const acts = await prisma.auditLog.findMany({ where: { target: head.code, action: { startsWith: "PORTAL_" } }, select: { action: true } });
  assert(["PORTAL_ENTRY_SET", "PORTAL_ACCOUNT_OPENED", "PORTAL_ACCOUNT_REISSUED", "PORTAL_ACCOUNT_CLOSED"].every((a) => acts.some((x) => x.action === a)), "设入口、开账号、重发、停用都有审计");
  console.log(`PORTAL PASSED — /${slug} · ${a1.login} · ${a2.login}`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
