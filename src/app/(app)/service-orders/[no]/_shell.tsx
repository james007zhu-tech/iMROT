/**
 * Shared frame for every step form under a service order (INTH, quote, PO, ERTH, RPTH, PMTH, DNTH, acceptance, invoice …):
 * back to the order top-left (rule ③), the order in brief, the upload/paste box (rule ④), then the form.
 */
import { currentEmployee } from "@/server/auth";
import { mayOpenOrder } from "@/server/scope";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { getServiceOrder } from "@/server/slm";
import { prisma } from "@/lib/db";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { MediaBox } from "@/components/MediaBox";
import { mediaOf, type Att } from "@/lib/media";
import { FormMemory } from "@/components/FormMemory";
import { AssetTriple, FaultText, PageHeader, Tag, btnGhost, btnPrimary } from "@/components/ui";
import { OrderStatusBadge } from "@/components/StatusBadge";
import type { RecognizeKind } from "@/lib/recognize";
import { can } from "@/lib/caps";
import { assetBriefing, orderContext } from "@/server/briefing";
import { AssetBrief } from "@/components/AssetBrief";
import { headers } from "next/headers";
import { BackLink } from "@/components/BackLink";
import { OrderChain, chainStepOf } from "@/components/OrderChain";

export type Order = NonNullable<Awaited<ReturnType<typeof getServiceOrder>>>;

export async function loadOrder(no: string): Promise<Order> {
  const o = await getServiceOrder(no);
  if (!o) notFound();
  const me = await currentEmployee();
  if (!(await mayOpenOrder(me, o.id))) redirect("/no-access?scope=1"); // 数据范围: an order outside the person's range answers 无权限
  // PUR works by order number (派修单 v2 第 4 条): who the customer is — name, address, tax id, people — never reaches their pages
  // 2026-11-30 (朱总: 客户的名称字段的可见权限：所有人): the name is theirs to see now.
  // 2026-12-02 (朱总: 名称、税号、地址等公开信息对公司内部所有人可见): so are the tax number and the address; the customer's people still are not
  if (!can.customerDetails(me)) {
    const c = o.customer as Record<string, unknown>;
    for (const k of Object.keys(c)) if (!["id", "code", "name", "nameLocal", "shortName", "taxId", "branchCode", "addressEn", "addressLocal", "billingAddress", "paymentTermDays", "paymentTerms", "entityId", "countryCode", "currency"].includes(k) && (typeof c[k] === "string" || Array.isArray(c[k]))) c[k] = Array.isArray(c[k]) ? [] : "";
    (o as { contact?: unknown; reportedBy?: unknown }).contact = null; (o as { reportedBy?: unknown }).reportedBy = null;
  }
  return o;
}

/**
 * What a step form stands on. Usually a QTTH; for ERTH and INTH it may be the machines alone (设备优先, 朱总 2026-11-11):
 * then there is no order number or status, and `back` says where the form came from.
 */
export interface StepSubject {
  no?: string; id?: string; status?: Order["status"];
  assets: Order["assets"]; customer: { name: string }; plant?: { code: string } | null;
  customerRef?: string | null; reportedSymptom?: string | null; reportedAlarm?: string | null;
  back?: { href: string; label: string };
}

/** The machines themselves as the subject of a form: ERTH or INTH opened from the ATH. */
export async function assetSubject(codes: string[], back: { href: string; label: string }): Promise<StepSubject | null> {
  const found = await prisma.asset.findMany({ where: { code: { in: codes } }, include: { model: { include: { series: { include: { brand: true } } } }, customer: true, plant: true } });
  const assets = codes.map((c) => found.find((a) => a.code === c)).filter((a): a is (typeof found)[number] => !!a);
  if (!assets.length || !assets[0].customer) return null;
  return { assets: assets.map((asset, i) => ({ serviceOrderId: "", assetId: asset.id, isPrimary: i === 0, asset })), customer: assets[0].customer, plant: assets[0].plant, back };
}

export async function OrderBrief({ order }: { order: StepSubject }) {
  const [t, u] = await Promise.all([getTranslations("common"), getTranslations("ui")]);
  return (
    <div className="flex flex-wrap items-start gap-x-8 gap-y-2 rounded-xl border bg-white px-4 py-3 text-sm xl:py-1.5">
      {order.assets.map((l) => <AssetTriple key={l.assetId} asset={l.asset} />)}
      <div className="flex flex-col"><span className="text-xs text-navy/70">{u("customerPlantLocation")}</span><span>{order.customer.name}{order.plant ? ` · ${order.plant.code}` : ""}{order.assets[0]?.asset.location ? ` · ${order.assets[0].asset.location}` : ""}</span></div>
      {order.customerRef && <div className="flex flex-col"><span className="text-xs text-navy/70">{t("customerRef")}</span><span className="font-mono">{order.customerRef}</span></div>}
      {order.reportedSymptom && <div className="flex max-w-md flex-col"><span className="text-xs text-navy/70">{t("symptom")}</span><FaultText>{order.reportedSymptom}{order.reportedAlarm ? ` · ${order.reportedAlarm}` : ""}</FaultText></div>}
    </div>
  );
}

export async function StepPage({ order, title, badge, formId = "f", kind, uploadTitle, uploadHint, lineFields, context, dictate, brief, media, mediaHint, saveLabel, extraActions, wide, ok, error, notice, here, children }: {
  /** 照片、视频和附件 (朱总 2026-12-03): the form's own media box — what the record already keeps is shown, more is added; posted as `media` and read by atts() */
  media?: Att[]; mediaHint?: string;
  /** the document number this page is about, when the path alone does not say it (the chain marks it "this page") */ here?: string[];
  order: StepSubject; title: React.ReactNode; badge?: React.ReactNode; formId?: string; kind?: RecognizeKind; uploadTitle?: string; uploadHint?: string; lineFields?: Record<string, string>; context?: string; dictate?: boolean; /** show 这台设备的底细 for the first machine (field forms) */ brief?: boolean;
  saveLabel: React.ReactNode; extraActions?: React.ReactNode; /** a long form laid out in two columns on a very wide screen: it may use the width */ wide?: boolean; ok?: string; error?: string; notice?: string; children: React.ReactNode;
}) {
  const t = await getTranslations("common"); // error codes and field names are translated by Flash
  // every step knows what the order already holds: the upload box and the i assistant both get it (no retyping)
  const ctx = context ?? (order.no ? await orderContext(order as Order).catch(() => undefined) : undefined);
  const u = await getTranslations("ui");
  // 统一 (朱总 2026-11-29 22:55): top-left is the back button — back to where the person came from; the way to the order's
  // overview is always top-right; and the order's document chain stands under the title of every step
  const back = order.back ?? { href: `/service-orders/${order.no}`, label: `${u("orderOverview")} ${order.no ?? ""}` };
  const path = (await headers()).get("x-dcit-path");
  const card = brief && order.assets[0] ? await assetBriefing(order.assets[0].asset.code, { symptom: order.reportedSymptom, alarm: order.reportedAlarm, orderId: order.id }).catch(() => null) : null;
  return (
    <div data-step-page className={`space-y-4 xl:space-y-2 ${wide ? "min-[1700px]:max-w-[1880px]" : "min-[1700px]:max-w-[1560px]"}`}>
      <PageHeader back={back} title={title} badge={badge ?? (order.status ? <OrderStatusBadge status={order.status} /> : undefined)}
        actions={<>{order.no && <Link href={`/service-orders/${order.no}`} className={`${btnGhost} whitespace-nowrap`}>{u("orderOverview")} <span className="ml-1 font-mono">{order.no}</span></Link>}{saveLabel && <BackLink href={back.href} label={t("cancel")} className={btnGhost} />}{extraActions}{saveLabel && <button form={formId} className={btnPrimary}>{saveLabel}</button>}</>} />
      {order.no && <OrderChain no={order.no} here={here ?? chainStepOf(path)} />}
      <Flash ok={ok} error={error} />
      {notice && <div className="rounded-lg border border-alert bg-alert/10 px-4 py-2 text-sm text-alert-ink">{notice}</div>}
      <OrderBrief order={order} />
      <FormMemory formId={formId} />
      {/* the two boxes that take files stand side by side on a desk screen — one row instead of two */}
      <div className={kind && uploadTitle && media ? "grid gap-4 xl:grid-cols-2 xl:items-stretch xl:gap-2" : "contents"}>
      {kind && uploadTitle && <UploadRecognize kind={kind} formId={formId} title={uploadTitle} hint={uploadHint ?? ""} lineFields={lineFields} context={ctx} dictate={dictate} />}
      {kind && media && <MediaBox name="media" form={formId} kept={media} hint={mediaHint} prefix={kind.slice(0, 10)} />}
      </div>
      {!(kind && uploadTitle) && ctx && <div data-ai-context hidden>{ctx}</div>}
      {card && <AssetBrief brief={card} open={false} />}
      {children}
    </div>
  );
}

export function NumTag({ children }: { children: React.ReactNode }) {
  return <Tag><span className="font-mono">{children}</span></Tag>;
}

/** Attachments posted with the form: what the upload-and-read box stored, and what was added in the media box (照片、视频和附件). */
export function atts(f: FormData): { name: string; url: string; kind: string }[] {
  let read: { name: string; url: string; kind: string }[] = [];
  try { read = JSON.parse(String(f.get("attachments") || "[]")); } catch { /* none */ }
  // testVideoFiles: the final-test video uploaded in its own field on the repair report (VideoField) — an attachment like the rest
  const added = [...mediaOf(f.get("media")).map((a) => ({ name: a.name, url: a.url, kind: a.kind ?? "PHOTO" })), ...mediaOf(f.get("testVideoFiles")).map((a) => ({ name: a.name, url: a.url, kind: "VIDEO" }))];
  return [...read, ...added.filter((a) => !read.some((x) => x.url === a.url))];
}
export const str = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v || undefined; };
export const num = (f: FormData, k: string) => { const v = String(f.get(k) ?? "").trim(); return v ? Number(v) : undefined; };
export { dayNow } from "@/lib/dates";
