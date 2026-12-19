import { SealLink } from "@/components/SealLink";
import { ordersOfDocs } from "@/server/doc-orders";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { can } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { currentEmployee } from "@/server/auth";
import { docTypeAllowed, mayOpenOrder } from "@/server/scope";
import { DOC_PLACES } from "@/lib/doc-center";
import { OrderChain } from "@/components/OrderChain";
import { Card, PageHeader, Table, Tag, btnGhost } from "@/components/ui";
import { ReportFiles } from "@/components/ReportFiles";

export const dynamic = "force-dynamic";

/**
 * 一张单据自己的页面 (朱总 2026-11-29: "进入表单时，应该是进入到这个表单的实际内容" — not the order's status page).
 * ERTH, INTH, RPTH and PMTH show what was written on them; QTTH opens its quote; every other number opens where it
 * already has a page of its own. Someone outside the document's range is told it is not theirs to see.
 */
type Att = { name?: string; url: string; kind?: string };
const stamp = (v: Date | null | undefined) => (v ? localIso(v)!.slice(0, 16).replace("T", " ") : "—");

export default async function DocPage({ params }: { params: Promise<{ no: string }> }) {
  const { no } = await params;
  const me = await currentEmployee();
  if (/^(TEST-)?QT[A-Z]{2}\d/.test(no)) {
    // 报价是要反复改的 (朱总 2026-11-29): the number opens the quote itself — its lines — for as long as it can still
    // change; an order already invoiced opens the overview. 朱总 2026-11-30 10:43: "工程师的单据界面与我看到的不一样，他看到的
    // 还是一览 … 不是只改 MD 的界面": until then only those who see the price landed on the quote and everyone else on the
    // overview. Now every role lands on the same page; the page itself leaves out what a role may not see (an engineer
    // or purchasing gets the lines without price, cost and margin) and is read-only for whoever may not change it.
    const o = await prisma.serviceOrder.findUnique({ where: { no }, select: { status: true, mode: true } });
    if (!o) notFound();
    const open = ["RECEIVED", "ASSIGNED", "DIAGNOSING", "QUOTE_PENDING", "IN_PROGRESS", "ACCEPTANCE_PENDING", "ACCEPTED"].includes(o.status) && o.mode !== "AUTOMATION_PROJECT";
    redirect(open ? `/service-orders/${no}/quote` : `/service-orders/${no}`);
  }
  const doc = await prisma.document.findUnique({ where: { no }, include: { createdBy: { select: { name: true } }, customer: { select: { code: true, name: true } }, serviceOrder: { select: { id: true, no: true } } } });
  if (!doc) notFound();
  if (doc.serviceOrder && !(await mayOpenOrder(me, doc.serviceOrder.id))) redirect("/no-access?scope=1");
  if (!docTypeAllowed(me, doc.type)) redirect("/no-access?scope=1");
  if (!["ER", "IN", "RP", "PM"].includes(doc.type)) redirect(DOC_PLACES[doc.type]?.open(no, doc.serviceOrder?.no) ?? `/search?q=${no}`);
  // 进入表单本身 (朱总 2026-11-29 22:55: "维修报告我点进去之后不是表单"): the number opens the very form the paper was written
  // on, with what it says in the fields — to be corrected until the order is accepted, read-only after. What follows
  // below (a plain reading page) is only for a paper that has no such form to stand on.
  {
    const o = doc.serviceOrder?.no;
    if (doc.type === "RP" && o) redirect(`/service-orders/${o}/repair?doc=${no}`);
    if (doc.type === "PM" && o) redirect(`/service-orders/${o}/maintain?doc=${no}`);
    if (doc.type === "IN") {
      const x = await prisma.inspection.findUnique({ where: { no }, select: { draft: true, asset: { select: { code: true } } } });
      if (x && o) redirect(x.draft ? `/service-orders/${o}/inspect` : `/service-orders/${o}/inspect?doc=${no}`);
      if (x) redirect(x.draft ? `/inspections/new?asset=${x.asset.code}` : `/inspections/new?asset=${x.asset.code}&doc=${no}`);
    }
    if (doc.type === "ER") {
      if (o) redirect(`/service-orders/${o}/receive?doc=${no}`);
      const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: no, type: "RECEIVED_WORKSHOP" }, select: { asset: { select: { code: true } } } });
      if (evs.length) redirect(`/receiving/new?a=${[...new Set(evs.map((e) => e.asset.code))].join(",")}&doc=${no}`);
    }
  }
  const [t, u, n] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("nav")]);
  const loc = (v: string) => (v === "WORKSHOP" ? u("locWorkshop") : u("locSite"));
  const names = can.customerNames(me);
  const order = doc.serviceOrder?.no;
  // one ERTH can stand behind several orders (a motor to the partner, the rest to our bench): every one of them is linked
  const orders = [...new Set([...(order ? [order] : []), ...((await ordersOfDocs([no])).get(no) ?? [])])];

  const rows: [string, React.ReactNode][] = [];           // the head of the paper
  const blocks: [string, string | null | undefined][] = []; // what was written
  const tables: { title: string; head: string[]; rows: React.ReactNode[][] }[] = [];
  let atts: Att[] = [], draft = false, editHref: string | null = null;
  let perMachine: { code: string; files: Att[] }[] = [];
  const assetCell = (a: { code: string; serialNumber: string | null; model?: { code: string } | null }) => <><Link href={`/assets/${a.code}`} className="font-mono text-blue hover:underline">{a.code}</Link> {a.model?.code ?? ""}<span className="block text-xs text-navy/60">S/N {a.serialNumber ?? "—"}</span></>;

  if (doc.type === "IN") {
    const x = await prisma.inspection.findUnique({ where: { no }, include: { asset: { include: { model: true } }, engineer: { select: { name: true } } } });
    if (!x) notFound();
    draft = x.draft; if (draft && order) editHref = `/service-orders/${order}/inspect`;
    rows.push([t("asset"), assetCell(x.asset)], [u("inspector"), x.engineer.name], [u("inspectedAt"), stamp(x.inspectedAt)], [u("inspectPlace"), x.location ? loc(x.location) : "—"]);
    blocks.push([t("symptom"), x.symptoms], [u("testConditions"), x.conditions], [u("findings"), x.findings], [t("probableCause"), x.probableCause], [u("recommendationAuth"), x.recommendation], [u("instrumentCal"), x.instruments], [u("openIssues"), x.openIssues], [u("conclusionLimits"), x.conclusion]);
    const tests = (x.tests as { test?: string; criterion?: string; result?: string; recordId?: string }[] | null) ?? [];
    if (tests.length) tables.push({ title: u("evidence"), head: [u("testItem"), t("criterion"), t("result"), u("recordPhoto")], rows: tests.map((r) => [r.test ?? "", r.criterion ?? "", r.result ?? "", r.recordId ?? ""]) });
    const needs = (x.needs as { kind?: string; partSku?: string; description?: string; qty?: number; unit?: string }[] | null) ?? [];
    if (needs.length) tables.push({ title: u("needsList"), head: [u("partSku"), t("description"), t("qty")], rows: needs.map((r) => [r.partSku ?? "—", r.description ?? "", `${r.qty ?? ""} ${r.unit ?? ""}`]) });
    atts = (x.attachments as Att[] | null) ?? [];
  } else if (doc.type === "RP" || doc.type === "PM") {
    const x = await prisma.repairJob.findUnique({ where: { no }, include: { asset: { include: { model: true } }, engineer: { select: { name: true } } } });
    if (!x) notFound();
    rows.push([t("asset"), assetCell(x.asset)], [u("engineer"), x.engineer.name], [u("startedAt"), stamp(x.startedAt)], [u("finishedAt"), stamp(x.finishedAt)], [u("place"), loc(x.location)], [u("laborHours"), x.laborHours != null ? String(Number(x.laborHours)) : "—"]);
    if (doc.type === "RP") blocks.push([u("confirmedFault"), x.confirmedFault], [u("rootCause"), x.rootCause], [u("workPerformed"), x.workPerformed], [u("paramBackup"), x.configBackupRef], [u("openIssues"), x.openIssues], [u("conclusionLimits"), x.conclusion], [u("testVideo"), x.testVideo]);
    else blocks.push([u("pmLevel"), x.level], [u("runHoursNow"), x.runHours != null ? String(x.runHours) : null], [u("hazardsFound"), x.hazards], [u("handledNow"), x.handled], [u("consumablesUsed"), x.consumables], [u("recommendation"), x.recommendation], [u("conditionRating"), x.conditionRating], [u("nextPm"), [x.nextDueAt ? stamp(x.nextDueAt).slice(0, 10) : "", x.nextDueHours ? `+${x.nextDueHours} h` : ""].filter(Boolean).join(" / ") || null], [u("openIssues"), x.openIssues], [u("conclusionLimits"), x.conclusion]);
    const parts = (x.partsReplaced as { partSku?: string; qty?: number; oldSerial?: string; newSerial?: string; obthNo?: string }[] | null) ?? [];
    if (parts.length) tables.push({ title: u("partsReplaced"), head: [u("partSku"), t("qty"), u("snOld"), u("snNew"), "OBTH"], rows: parts.map((r) => [r.partSku ?? "", String(r.qty ?? ""), r.oldSerial ?? "", r.newSerial ?? "", r.obthNo ? <Link key="o" href={`/parts/movement/${r.obthNo}`} className="font-mono text-blue hover:underline">{r.obthNo}</Link> : ""]) });
    const tests = (x.tests as { test?: string; criterion?: string; result?: string; pass?: boolean }[] | null) ?? [];
    if (tests.length) tables.push({ title: u("testVerify"), head: [u("testItem"), t("criterion"), t("result"), u("pass")], rows: tests.map((r) => [r.test ?? "", r.criterion ?? "", r.result ?? "", r.pass == null ? "" : r.pass ? "✓" : "✗"]) });
    const list = (x.checklist as { item?: string; criterion?: string; measured?: string; verdict?: string }[] | null) ?? [];
    if (list.length) tables.push({ title: u("pmChecklist"), head: [u("testItem"), t("criterion"), t("result"), ""], rows: list.map((r) => [r.item ?? "", r.criterion ?? "", r.measured ?? "", r.verdict ?? ""]) });
    atts = (x.attachments as Att[] | null) ?? [];
  } else {
    const evs = await prisma.assetEvent.findMany({ where: { sourceDocNo: no, type: "RECEIVED_WORKSHOP" }, orderBy: { occurredAt: "asc" }, include: { asset: { include: { model: true } } } });
    const p0 = (evs[0]?.payload ?? {}) as { sender?: string; handling?: string; photoRefs?: string };
    rows.push([u("sender"), can.customerDetails(me) ? p0.sender ?? "—" : "—"], [u("receivedAt"), stamp(evs[0]?.occurredAt ?? doc.issuedAt)], [u("handling"), p0.handling ?? "—"], [u("photoRefs"), p0.photoRefs ?? "—"]);
    tables.push({ title: u("receiving"), head: [t("asset"), u("accessoriesList"), u("conditionArrival"), u("customerFault")], rows: evs.map((e) => { const p = (e.payload ?? {}) as { accessories?: string; condition?: string; fault?: string }; return [assetCell(e.asset), <span key="a" className="whitespace-pre-line">{p.accessories ?? "—"}</span>, <span key="c" className="whitespace-pre-line">{p.condition ?? "—"}</span>, <span key="f" className="whitespace-pre-line">{p.fault ?? "—"}</span>]; }) });
    // 一一对应 (朱总 2026-12-03): each machine's own photos under its number, the papers of the whole ERTH after them
    const mine = (e: (typeof evs)[number]) => ((e.attachments as (Att & { own?: boolean })[] | null) ?? []).filter((a) => a.own);
    perMachine = evs.map((e) => ({ code: e.asset.code, files: mine(e) })).filter((m) => m.files.length);
    const taken = new Set(perMachine.flatMap((m) => m.files.map((f) => f.url)));
    atts = evs.flatMap((e) => (e.attachments as Att[] | null) ?? []).filter((a) => !taken.has(a.url));
  }
  const place = DOC_PLACES[doc.type];
  const listHref = doc.type === "IN" ? "/service-reports?kind=inspection" : doc.type === "RP" ? "/service-reports?kind=repair" : doc.type === "PM" ? "/service-reports?kind=maintenance" : `/documents?type=${doc.type}`;
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: listHref, label: n(place.nav) }} title={<span className="font-mono">{no}</span>} badge={<>{draft && <Tag hot>{u("draftTag")}</Tag>}{doc.voidedAt && <Tag hot>{u("docVoided")}</Tag>}</>}
        actions={<>
          {editHref && <Link href={editHref} className={btnGhost}>{u("continueDraft")}</Link>}
          {orders.map((o) => <Link key={o} href={`/service-orders/${o}`} className={btnGhost}>{u("orderOverview")} {o}</Link>)}
          {!draft && <a href={`/api/documents/${no}/render?format=pdf`} className={btnGhost}>PDF</a>}
          {!draft && <SealLink no={no} />}
        </>} />
      {order && <OrderChain no={order} here={[no]} />}
      <Card title={u("basicInfo")}>
        <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2 lg:grid-cols-3">
          <div><dt className="text-xs text-navy/60">{t("customer")}</dt><dd>{names ? doc.customer?.name ?? "—" : "—"}</dd></div>
          {rows.map(([k, v]) => <div key={k}><dt className="text-xs text-navy/60">{k}</dt><dd>{v}</dd></div>)}
          <div><dt className="text-xs text-navy/60">{u("executor")}</dt><dd>{doc.createdBy.name} · {stamp(doc.issuedAt)}</dd></div>
        </dl>
      </Card>
      {/* 照片和视频有自己的位置 (朱总 2026-12-03): right under the head of every document, not at the foot of the page */}
      {perMachine.map((m) => <ReportFiles key={m.code} files={m.files} title={`${u("erMachineMedia")} · ${m.code}`} />)}
      <ReportFiles files={atts} title={perMachine.length ? u("erPapers") : u("mediaAndFiles")} />
      {blocks.some(([, v]) => v) && <Card title={u("docContent")}>
        <dl className="space-y-3 text-sm">{blocks.filter(([, v]) => v).map(([k, v]) => <div key={k}><dt className="text-xs font-semibold text-navy/60">{k}</dt><dd className="whitespace-pre-line break-words">{typeof v === "string" && /^https?:\/\/\S+$/.test(v.trim()) ? <a href={v.trim()} target="_blank" rel="noreferrer" className="text-blue underline">{v.trim()}</a> : v}</dd></div>)}</dl>
      </Card>}
      {tables.map((tb) => <Card key={tb.title} title={tb.title}><Table head={tb.head}>{tb.rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>)}</Table></Card>)}
    </div>
  );
}
