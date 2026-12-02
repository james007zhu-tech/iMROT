/**
 * LINE OA bridge, OPTH side (朱总 2026-12-02), against a database. Invented companies only.
 * Forged or expired signatures are refused; a repair before the account is linked is refused; one customer's
 * LINE user cannot read another's requests; queueing the same push twice sends it once; a non-image upload is refused.
 *   npx tsx scripts/dev/probe-line.ts
 */
process.env.LINE_PUSH = "off";
process.env.BRIDGE_SECRET = "probe-line-secret";
process.env.LINE_PUSH_URL = "https://line.probe.invalid/push";
process.env.UPLOADS_DIR = "/tmp/dcit-line-probe";
delete process.env.TELEGRAM_BOT_TOKEN;
delete process.env.TELEGRAM_CHAT_ID;

import { prisma } from "../../src/lib/db";
import { signBridge } from "../../src/lib/line-sign";
import { thaiTaxIdFrom } from "../../src/lib/supplier";
import { enqueueLine } from "../../src/server/line-outbox";
import { pushLineOutbox } from "../../src/server/line-push";
import { decideLineRegistration } from "../../src/server/line";
import { GET as meGet } from "../../src/app/api/line/me/route";
import { POST as registerPost } from "../../src/app/api/line/register/route";
import { POST as repairPost } from "../../src/app/api/line/repair/route";
import { GET as requestsGet } from "../../src/app/api/line/requests/route";
import { POST as uploadPost } from "../../src/app/api/line/upload/route";

const assert = (c: unknown, m: string) => { if (!c) throw new Error(`LINE FAIL: ${m}`); console.log("  ok  " + m); };
const secret = process.env.BRIDGE_SECRET!;

function signed(method: string, path: string, userId: string, body: Buffer | string, opt?: { ts?: number; sig?: string | null; contentType?: string }) {
  const raw = typeof body === "string" ? Buffer.from(body) : body;
  const ts = String(opt?.ts ?? Date.now());
  const headers: Record<string, string> = { "x-bridge-ts": ts, "x-line-user": userId };
  if (opt?.sig !== null) headers["x-bridge-sig"] = opt?.sig ?? signBridge(secret, ts, userId, raw);
  if (opt?.contentType) headers["content-type"] = opt.contentType;
  else if (typeof body === "string" && body.startsWith("{")) headers["content-type"] = "application/json";
  return new Request(`http://opth.local${path}`, { method, headers, body: raw.length ? new Uint8Array(raw) : undefined });
}
const json = async (res: Response) => res.json() as Promise<Record<string, unknown>>;

async function main() {
  const stamp = Date.now().toString().slice(-7);
  let entity = await prisma.legalEntity.findFirst({ where: { countryCode: "TH" } });
  if (!entity) entity = await prisma.legalEntity.create({ data: { countryCode: "TH", code: "DCiT", nameEn: "Probe Entity", brand: "DCiT", localCurrency: "THB", bookCurrency: "CNY", vatRate: 0.07 } });
  let md = await prisma.employee.findFirst({ where: { role: "MD", active: true }, orderBy: { code: "asc" } });
  if (!md) md = await prisma.employee.create({ data: { code: "ETH2611001", entityId: entity.id, name: "Probe MD", role: "MD", passwordHash: "x" } });
  const eng = await prisma.employee.create({ data: { code: `ETHP${stamp}`, entityId: entity.id, name: "Probe Eng", role: "ENGINEER", passwordHash: "x" } });
  const taxA = thaiTaxIdFrom(`01056${stamp}`), taxC = thaiTaxIdFrom(`01057${stamp}`);
  const nameA = `ProbeLineCo${stamp}`;
  const cust = async (code: string, taxId: string, name: string) => prisma.customer.create({ data: { code, entityId: entity.id, name, taxId, branchCode: "00000" } });
  const A = await cust(`CTHP${stamp}A`, taxA, nameA);
  const B = await cust(`CTHP${stamp}B`, thaiTaxIdFrom(`01058${stamp}`), `ProbeLineOther${stamp}`);
  const sister = await cust(`CTHP${stamp}S`, thaiTaxIdFrom(`01059${stamp}`), `ProbeLineSister${stamp}`);
  await prisma.customer.update({ where: { id: sister.id }, data: { portalWithId: A.id } });
  await prisma.plant.create({ data: { customerId: A.id, code: "P1", name: "Rayong" } });
  const regBody = (taxId: string, company: string) => JSON.stringify({ company, taxId, branch: "00000", contactName: "สมชาย", title: "ช่าง", phone: "0890001122", email: `line${stamp}@example.com`, siteName: "โรง 1", siteAddress: "99 Sample Rd", locale: "th", lineName: "Somchai" });

  console.log("签名");
  const bad = await registerPost(signed("POST", "/api/line/register", "Ubad", regBody(taxA, nameA), { sig: "ab" }));
  const old = await registerPost(signed("POST", "/api/line/register", "Ubad", regBody(taxA, nameA), { ts: Date.now() - 10 * 60_000 }));
  const bare = await registerPost(signed("POST", "/api/line/register", "Ubad", regBody(taxA, nameA), { sig: null }));
  assert(bad.status === 403 && old.status === 403 && bare.status === 403, `伪造、过期、没有签名都是 403（${bad.status}/${old.status}/${bare.status}）`);

  console.log("未绑定不能报修");
  const ua = `UprobeA${stamp}`, ub = `UprobeB${stamp}`, uc = `UprobeC${stamp}`;
  const unlinked = await repairPost(signed("POST", "/api/line/repair", ua, JSON.stringify({ urgency: "STOPPED", machines: [{ brand: "ABB", faultCode: "2340" }] })));
  assert(unlinked.status === 403, "还没有绑定的 userId 报修：403");
  const badTax = await registerPost(signed("POST", "/api/line/register", ua, regBody("0105556000001", nameA)));
  assert(badTax.status === 400, "税号校验位不对：400");
  const pending = await registerPost(signed("POST", "/api/line/register", ua, regBody(taxA, nameA)));
  const pendingBody = await json(pending);
  assert(pending.status === 200 && typeof pendingBody.id === "string" && (await prisma.contact.count({ where: { lineUserId: ua } })) === 0, "注册只写待核对，不建联系人");
  const again = await registerPost(signed("POST", "/api/line/register", ua, regBody(taxA, nameA)));
  assert(again.status === 409, "同一个 LINE 已有待核对：409");
  const still = await repairPost(signed("POST", "/api/line/repair", ua, JSON.stringify({ machines: [{ brand: "ABB" }] })));
  const who = await json(await meGet(signed("GET", "/api/line/me", ua, "")));
  assert(still.status === 403 && who.status === "PENDING", "待核对期间报修仍是 403，/me 是 PENDING");
  const received = await prisma.lineOutbox.findFirst({ where: { kind: "REGISTER_RECEIVED", ref: String(pendingBody.id) } });
  assert(!!received, "注册回执入队一次");

  console.log("员工批准");
  const refused = async (run: () => Promise<unknown>) => { try { await run(); return ""; } catch (e) { return (e as Error).message.split(":")[0]; } };
  assert((await refused(() => decideLineRegistration({ id: String(pendingBody.id), actorCode: eng.code, approve: true }))) === "NO_PERMISSION", "工程师不能批 LINE 注册");
  const pendC = await registerPost(signed("POST", "/api/line/register", uc, regBody(taxC, `ProbeLineNew${stamp}`)));
  const idC = String((await json(pendC)).id);
  assert((await refused(() => decideLineRegistration({ id: idC, actorCode: md.code, approve: false }))) === "REASON_REQUIRED", "拒绝必须写原因");
  await decideLineRegistration({ id: idC, actorCode: md.code, approve: false, note: "税号对不上" });
  const afterReject = await json(await meGet(signed("GET", "/api/line/me", uc, "")));
  const retry = await registerPost(signed("POST", "/api/line/register", uc, regBody(taxC, `ProbeLineNew${stamp}`)));
  assert(afterReject.status === "NONE" && retry.status === 200, "拒绝之后可以重新提交");
  const approved = await decideLineRegistration({ id: String(pendingBody.id), actorCode: md.code, approve: true });
  const linked = await prisma.contact.findUniqueOrThrow({ where: { lineUserId: ua } });
  const customersAfter = await prisma.customer.count({ where: { taxId: taxA } });
  assert(approved.customerCode === A.code && linked.customerId === A.id && customersAfter === 1, "税号已有档案：同事批准后只加联系人，不新建客户");
  assert((await prisma.auditLog.count({ where: { action: "LINE_REGISTER_APPROVED", target: A.code } })) === 1, "批准写入审计");
  const profile = await json(await meGet(signed("GET", "/api/line/me", ua, "")));
  const profileText = JSON.stringify(profile);
  assert(profile.status === "LINKED" && (profile.customer as { code: string }).code === A.code && !profileText.includes(taxA) && !profileText.includes("0890001122"), "/me 只给客户编号和名称，没有税号和电话");
  const sites = profile.sites as { name: string; customerId: string }[];
  assert(sites.some((s) => s.name === "Rayong" && s.customerId === A.id), "现场只带名称，给报修选公司用");

  console.log("看不到别家");
  const contactB = await prisma.contact.create({ data: { customerId: B.id, name: "B", lineUserId: ub, locale: "th" } });
  const secretNote = `SECRET-${stamp}-ONLY-B`;
  const reqB = await prisma.portalRequest.create({ data: { customerId: B.id, contactId: contactB.id, kind: "REPAIR", status: "NEW", note: secretNote, machines: [] } });
  const orderNo = `QTTHP${stamp}`;
  await prisma.serviceOrder.create({ data: { no: orderNo, entityId: entity.id, customerId: B.id, createdById: md.id, status: "QUOTE_PENDING" } });
  const listA = await json(await requestsGet(signed("GET", "/api/line/requests", ua, "")));
  const listB = await json(await requestsGet(signed("GET", "/api/line/requests", ub, "")));
  const textA = JSON.stringify(listA), textB = JSON.stringify(listB);
  const shortB = reqB.id.slice(-6).toUpperCase();
  assert(!textA.includes(orderNo) && !textA.includes(shortB) && !textA.includes(secretNote) && !textA.includes(reqB.id), "A 的 userId 读不到 B 的申请和订单");
  assert(textB.includes(orderNo) && textB.includes(shortB), "B 看得到自己的申请和订单");

  console.log("报修不建档");
  const assetsBefore = await prisma.asset.count(), ordersBefore = await prisma.serviceOrder.count({ where: { customerId: A.id } });
  const repair = await repairPost(signed("POST", "/api/line/repair", ua, JSON.stringify({ companyId: B.id, urgency: "STOPPED", note: "过流", machines: [{ brand: "ABB", model: "ACS880", serial: `SN${stamp}`, faultCode: "2340", photo: { name: "p.jpg", url: "/api/uploads/probe.jpg" } }] })));
  const repairBody = await json(repair);
  const filed = await prisma.portalRequest.findFirstOrThrow({ where: { contactId: linked.id, source: "LINE" }, orderBy: { at: "desc" } });
  assert(repair.status === 200 && repairBody.ref === filed.id.slice(-6).toUpperCase(), "报修返回和门户一样的 6 位编号");
  assert(filed.customerId === A.id && filed.status === "NEW" && filed.urgency === "STOPPED" && (await prisma.asset.count()) === assetsBefore && (await prisma.serviceOrder.count({ where: { customerId: A.id } })) === ordersBefore, "别家的 companyId 不算；不建 ATH、不开业务单");
  const machines = filed.machines as { state: string; doubt: boolean; faultCode?: string }[];
  assert(machines[0].state === "new" && machines[0].doubt === true && machines[0].faultCode === "2340", "铭牌先标成待核对的新设备");
  const sisterRepair = await repairPost(signed("POST", "/api/line/repair", ua, JSON.stringify({ companyId: sister.id, urgency: "NONE", machines: [{ brand: "Siemens", faultCode: "F30001" }] })));
  assert(sisterRepair.status === 200 && (await prisma.portalRequest.findFirst({ where: { customerId: sister.id, contactId: linked.id, source: "LINE" } })), "代管的公司：companyId 沿用门户的校验，可以落在那家");

  console.log("重复入队只发一次");
  const queued = await prisma.lineOutbox.findFirstOrThrow({ where: { kind: "REPAIR_RECEIVED", ref: filed.id, contactId: linked.id } });
  assert((await enqueueLine(prisma, { kind: "REPAIR_RECEIVED", ref: filed.id, contactId: linked.id })) === false, "同样的报修回执再入队一次被丢掉");
  assert((await prisma.lineOutbox.count({ where: { kind: "REPAIR_RECEIVED", ref: filed.id, contactId: linked.id } })) === 1, "队里仍然只有一条");
  const sent: { body: string; sig: string; to: string; ts: string }[] = [];
  const orig = global.fetch;
  global.fetch = (async (_url: string, init?: RequestInit) => {
    const headers = init?.headers as Record<string, string>;
    sent.push({ body: String(init?.body ?? ""), sig: headers["x-bridge-sig"], to: headers["x-line-user"], ts: headers["x-bridge-ts"] });
    return new Response("ok", { status: 200 });
  }) as typeof fetch;
  const ids = (await prisma.lineOutbox.findMany({ where: { sentAt: null, OR: [{ contactId: linked.id }, { contactId: String(pendingBody.id) }, { ref: String(pendingBody.id) }] }, select: { id: true } })).map((r) => r.id);
  const first = await pushLineOutbox({ ids });
  const repairPushes = sent.filter((s) => { const b = JSON.parse(s.body) as { kind: string; params: { ref: string } }; return b.kind === "REPAIR_RECEIVED" && b.params.ref === filed.id.slice(-6).toUpperCase(); });
  assert(first.sent >= 1 && repairPushes.length === 1, `这条报修只推了一次（${repairPushes.length}）`);
  const sample = JSON.parse(repairPushes[0].body) as { to: string; key: string; params: { ref: string; when: string }; kind: string };
  assert(sample.to === ua && sample.key === queued.id && repairPushes[0].sig === signBridge(secret, repairPushes[0].ts, ua, repairPushes[0].body), "推送带同样的 HMAC，key 是队列行");
  assert(!repairPushes[0].body.includes(nameA) && !repairPushes[0].body.includes("0890001122") && !repairPushes[0].body.includes("ACS880"), "推送内容只有编号和时间，没有客户名、电话、型号");
  const second = await pushLineOutbox({ ids });
  assert(second.sent === 0 && sent.filter((s) => (JSON.parse(s.body) as { kind: string }).kind === "REPAIR_RECEIVED" && (JSON.parse(s.body) as { params: { ref: string } }).params.ref === filed.id.slice(-6).toUpperCase()).length === 1, "再跑一次不会重发");

  console.log("额度用尽就停");
  const before429 = sent.length;
  await enqueueLine(prisma, { contactId: linked.id, kind: "PICKUP_SET", ref: `q1${stamp}` });
  await enqueueLine(prisma, { contactId: linked.id, kind: "MACHINE_RECEIVED", ref: `q2${stamp}` });
  global.fetch = (async () => new Response("no", { status: 429 })) as typeof fetch;
  const quotaIds = (await prisma.lineOutbox.findMany({ where: { ref: { in: [`q1${stamp}`, `q2${stamp}`] } }, select: { id: true } })).map((r) => r.id);
  const stopped = await pushLineOutbox({ ids: quotaIds });
  const held = await pushLineOutbox({ ids: quotaIds });
  global.fetch = orig;
  const marked = await prisma.lineOutbox.findFirst({ where: { ref: `q1${stamp}` } });
  const other = await prisma.lineOutbox.findFirst({ where: { ref: `q2${stamp}` } });
  assert(stopped.stopped === true && held.stopped === true && marked?.error?.startsWith("QUOTA:") && !other?.sentAt && sent.length === before429, "429 停下当月剩余的推送，下一条不再发出");
  await prisma.lineOutbox.deleteMany({ where: { ref: { in: [`q1${stamp}`, `q2${stamp}`] } } }); // the stop is real: don't leave a dev database paused for the month

  console.log("上传");
  const plain = new FormData();
  plain.set("file", new File(["hello"], "note.txt", { type: "text/plain" }));
  const drafted = new Request("http://opth.local/api/line/upload", { method: "POST", body: plain });
  const raw = Buffer.from(await drafted.arrayBuffer());
  const up = await uploadPost(signed("POST", "/api/line/upload", ua, raw, { contentType: drafted.headers.get("content-type")! }));
  assert(up.status === 400, `不是图片：400（${up.status} ${(await up.clone().text()).slice(0, 80)}）`);
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const okUp = await uploadPost(signed("POST", "/api/line/upload", ua, jpeg, { contentType: "image/jpeg" }));
  const saved = await json(okUp);
  const file = saved.file as { name?: string; url?: string } | undefined;
  assert(okUp.status === 200 && !!file?.url && file.url.startsWith("/api/uploads/"), "一张很小的 JPEG 存进上传目录");
  console.log("LINE PASSED");
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
