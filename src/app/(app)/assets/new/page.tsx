import Link from "next/link";
import { createCustomerAtIntake, plantAtIntake } from "@/server/crm";
import { assetBySerial, attachProjectAsset } from "@/server/asset-first";
import { ScopedSelect } from "@/components/ScopedSelect";
import { parsePower } from "@/lib/power";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { ensureModel, onboardAsset, relateAssets } from "@/server/alm";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { Flash } from "@/components/Flash";
import { UploadRecognize } from "@/components/UploadRecognize";
import { sortShots } from "@/server/photo-sort";
import { MediaBox } from "@/components/MediaBox";
import { mediaOf } from "@/lib/media";
import { FormMemory } from "@/components/FormMemory";
import { ModelPicker } from "@/components/ModelPicker";
import { SerialInput } from "@/components/SerialInput";
import { Alert, Card, Field, Grid, PageHeader, btnGhost, btnPrimary, inputCls } from "@/components/ui";
import { assetScope, customerScope } from "@/server/scope";

export const dynamic = "force-dynamic";

/** 新增设备 (建档 / 接管) — wireframe 2. Six required items; ATH is allocated by the server. */
export default async function NewAsset({ searchParams }: { searchParams: Promise<{ error?: string; customerId?: string; next?: string; param?: string; serial?: string; order?: string }> }) {
  const { error, customerId, next, param, serial: serial0, order: orderNo } = await searchParams;
  // 设备优先: opened from the machine picker of a QTTH, ERTH or INTH (`next`), or to file what a project delivers (`order`)
  const safeNext = next && /^\/(receiving|inspections|service-orders)\/new(\?[\w=&,%.-]*)?$/.test(next) ? next : undefined;
  const here = `/assets/new?${new URLSearchParams({ ...(customerId ? { customerId } : {}), ...(safeNext ? { next: safeNext, param: param === "asset" ? "asset" : "a" } : {}), ...(orderNo ? { order: orderNo } : {}) })}`;
  const [t, u, ts] = await Promise.all([getTranslations("common"), getTranslations("ui"), getTranslations("assetStatus")]);
  const me0 = await currentEmployee();
  const [customers, models, employees, others] = await Promise.all([
    prisma.customer.findMany({ where: await customerScope(me0), orderBy: { name: "asc" }, include: { plants: true } }),
    prisma.model.findMany({ include: { series: { include: { brand: true } } }, orderBy: { code: "asc" } }),
    prisma.employee.findMany({ where: { active: true }, orderBy: { name: "asc" } }),
    prisma.asset.findMany({ where: { AND: [await assetScope(me0), { type: { in: ["MOTOR", "PANEL", "PLC"] } }] }, select: { code: true, type: true, serialNumber: true, customer: { select: { name: true } } }, orderBy: { code: "desc" }, take: 300 }),
  ]);

  async function submit(form: FormData) {
    "use server";
    await guarded(async () => {
      const me = await currentEmployee();
      const noSerial = form.get("noSerial") === "on";
      const serial = noSerial ? "" : String(form.get("serialNumber") ?? "").trim();
      const modelCode = String(form.get("modelCode") ?? "").trim();
      const twin = serial ? await assetBySerial(prisma, serial) : null;
      const dup = twin && await prisma.asset.findFirst({ where: { id: twin.id }, include: { customer: { select: { name: true } }, plant: { select: { code: true } } } });
      if (dup) throw new Error(`SERIAL_EXISTS:${serial}:${dup.code}:${dup.customer?.name ?? ""}${dup.plant ? ` · ${dup.plant.code}` : ""}`);
      const atts = JSON.parse(String(form.get("attachments") || "[]")) as { name: string; url: string; kind: string }[];
      // 自动归类 (朱总 2026-12-29 "上传几张图片后，应自动归类到设备外观和铭牌，而不是让人来分类"): several photos dropped into the
      // box at the top are looked at once and each goes to its place — the plate, the machine itself, where it stands; one
      // photo alone is the nameplate as before, and so is everything when the look could not be taken
      const pics = atts.filter((a) => /\.(jpe?g|png|webp)$/i.test(a.url));
      const looked = pics.length > 1 ? await sortShots(pics) : null;
      if (looked?.sorted) pics.forEach((a, i) => { a.kind = looked.kinds[i]; });
      const plate = looked?.sorted ? pics.find((a) => a.kind === "NAMEPLATE") : atts[0];
      const num = (k: string) => (form.get(k) ? Number(form.get(k)) : undefined);
      const txt = (k: string) => String(form.get(k) ?? "").trim() || undefined;
      const power = parsePower(txt("ratedPowerKw")); // "2x4" = a double-axis module, two axes of 4 kW
      // a model the library does not have yet is added to it here, from the same form
      const model = modelCode ? (await ensureModel({ brand: txt("brand") ?? "", series: txt("series") ?? "", modelCode, assetType: txt("type"), ratedPowerKw: power.kw, axes: power.axes, ratedVoltageV: num("ratedVoltageV"), ratedCurrentA: num("ratedCurrentA"), actorId: me.id })).model : null;
      const custId = await customerOf(String(form.get("customerId") ?? ""), me.code);
      const asset = await onboardAsset({
        createdByEmployeeCode: me.code,
        type: form.get("type") as "VFD",
        origin: form.get("origin") as "TAKEOVER",
        initialStatus: form.get("initialStatus") as "IN_SERVICE",
        serialNumber: serial || undefined, noSerial,
        modelId: model?.id,
        customerId: custId,
        plantId: await plantAtIntake({ actorCode: me.code, customerId: custId, value: txt("plantId") }),
        location: txt("location"),
        responsibleEmployeeId: txt("responsibleEmployeeId"),
        customerAssetNo: txt("customerAssetNo"),
        installedAt: form.get("installedAt") ? new Date(String(form.get("installedAt"))) : undefined,
        nameplatePhoto: plate?.url,
        configuration: { ratedPowerKw: power.kw, axes: power.axes, ratedVoltageV: num("ratedVoltageV"), ratedCurrentA: num("ratedCurrentA"), options: txt("options"), photos: [...atts, ...mediaOf(form.get("shotOverview"), "OVERVIEW"), ...mediaOf(form.get("shotLocation"), "LOCATION")] },
        operatingConditions: { loadType: txt("loadType"), hoursPerDay: num("hoursPerDay"), environment: txt("environment"), grid: txt("grid") },
      });
      for (const rel of ["DRIVES", "INSTALLED_IN", "CONTROLLED_BY"] as const) {
        const to = txt(`rel_${rel}`);
        if (to) await relateAssets({ fromCode: asset.code, toCode: to, relation: rel, actorEmployeeCode: me.code });
      }
      if (orderNo) await attachProjectAsset({ orderNo, assetCode: asset.code, actorCode: me.code });
      // an internal serial number means a label must go on the machine: straight to the label
      const to = form.get("print") || noSerial ? `/assets/${asset.code}/label` : orderNo ? `/service-orders/${orderNo}/project` : safeNext ? `${safeNext}${safeNext.includes("?") ? "&" : "?"}${param === "asset" ? "asset" : "a"}=${asset.code}` : `/assets/${asset.code}`;
      return { ok: asset.code, to };
    }, here);
  }

  // Server errors come back as codes so the warning can be shown in the viewer's language.
  const [code, a1, a2, a3] = (error ?? "").split(":");
  const known = code === "SERIAL_EXISTS" || code === "MODEL_UNKNOWN";
  return (
    <div className="space-y-4">
      <PageHeader back={{ href: "/assets", label: u("backToAssets") }} title={u("newAsset")}
        actions={<><Link href="/assets" className={btnGhost}>{t("cancel")}</Link><button form="f" name="print" value="1" className={btnGhost}>{u("savePrintLabel")}</button><button form="f" className={btnPrimary}>{t("save")}</button></>} />
      {error && !known && <Flash error={error} />}
      <FormMemory formId="f" />
      <UploadRecognize kind="asset" formId="f" title={u("upAssetTitle")} hint={u("upAssetHint")} />
      <form id="f" action={submit} className="space-y-4">
        <Card title={u("identity")}>
          <Grid>
            <Field label={t("type")} required><select name="type" className={inputCls}>{["VFD", "MOTOR", "PLC", "PANEL", "DRIVE_TRAIN", "SENSOR", "OTHER"].map((x) => <option key={x} value={x}>{t(x)}</option>)}</select></Field>
            <Field label={t("origin")} required><select name="origin" className={inputCls}><option value="TAKEOVER">{t("TAKEOVER")}</option><option value="NEW_INSTALL">{t("NEW_INSTALL")}</option></select></Field>
            <Field label={u("initialStatus")} required><select name="initialStatus" className={inputCls}><option value="IN_SERVICE">{ts("IN_SERVICE")}</option><option value="ONBOARDED">{ts("ONBOARDED")}</option><option value="SPARE">{ts("SPARE")}</option></select></Field>
            <ModelPicker models={models.map((m) => ({ brand: m.series.brand.name, series: m.series.name, code: m.code }))} inputCls={inputCls} labels={{ brand: u("brand"), series: u("series"), model: u("modelCodeLabel"), unknown: u("modelNotInLibrary") }} />
            <Field label={u("serialLabel")} required><SerialInput inputCls={inputCls} initial={serial0 ?? ""} noSerialLabel={u("noSerial")} noSerialHint={u("noSerialHint")} text={u("serialExists", { serial: "{serial}", code: "{code}", where: "{where}" })} /></Field>
            <Field label={t("customer")} required><select name="customerId" required data-add="" defaultValue={customerId ?? ""} className={inputCls}><option value="">—</option>{customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select><span className="text-xs text-navy/60">{u("customerAddHint")}</span></Field>
            <Field label={u("plantWorkshop")}><ScopedSelect name="plantId" follow="customerId" add className={inputCls} options={customers.flatMap((c) => c.plants.map((p) => ({ value: p.id, scope: c.id, label: `${p.code} ${p.name}`, wide: `${c.name} · ${p.code} ${p.name}` })))} /><span className="text-xs text-navy/60">{u("plantAddHint")}</span></Field>
            <Field label={u("locationPosition")} required><input name="location" required className={inputCls} /></Field>
            <Field label={t("responsible")} required><select name="responsibleEmployeeId" required className={inputCls}><option value="">—</option>{employees.map((e) => <option key={e.id} value={e.id}>{e.code} {e.name}</option>)}</select></Field>
            <Field label={t("customerAssetNo")}><input name="customerAssetNo" className={inputCls} /></Field>
          </Grid>
          {code === "SERIAL_EXISTS" && <Alert>{u("serialExists", { serial: a1, code: a2, where: a3 })} <Link className="underline" href={`/assets/${a2}`}>{a2}</Link></Alert>}
          {code === "MODEL_UNKNOWN" && <Alert>{u("modelUnknown", { model: a1 })} <Link className="underline" href="/models">{u("modelLibrary")}</Link></Alert>}
        </Card>
        <Card title={u("configConditions")}>
          <Grid>
            <Field label={u("ratedPower")}><input name="ratedPowerKw" inputMode="decimal" placeholder={u("ratedPowerPh")} className={inputCls} /></Field>
            <Field label={u("ratedVoltage")}><input name="ratedVoltageV" type="number" className={inputCls} /></Field>
            <Field label={u("ratedCurrent")}><input name="ratedCurrentA" type="number" step="0.01" className={inputCls} /></Field>
            <Field label={u("options")}><input name="options" className={inputCls} /></Field>
            <Field label={u("loadType")}><input name="loadType" className={inputCls} /></Field>
            <Field label={u("hoursPerDay")}><input name="hoursPerDay" type="number" className={inputCls} /></Field>
            <Field label={u("environment")}><input name="environment" className={inputCls} /></Field>
            <Field label={u("grid")}><input name="grid" className={inputCls} /></Field>
            <Field label={t("installedAt")}><input name="installedAt" type="date" className={inputCls} /></Field>
          </Grid>
        </Card>
        <Card title={u("relatedAssets")}>
          <Grid>
            {(["DRIVES", "INSTALLED_IN", "CONTROLLED_BY"] as const).map((r) => (
              <Field key={r} label={u(`rel_${r}`)}>
                <select name={`rel_${r}`} className={inputCls}><option value="">—</option>{others.filter((o) => (r === "DRIVES" ? o.type === "MOTOR" : r === "INSTALLED_IN" ? o.type === "PANEL" : o.type === "PLC")).map((o) => <option key={o.code} value={o.code}>{o.code} · {o.customer?.name ?? ""} · S/N {o.serialNumber}</option>)}</select>
              </Field>
            ))}
          </Grid>
        </Card>
        {/* 设备的三类照片 (朱总 2026-12-03): the nameplate went into the box at the top; the whole machine and where it stands go here */}
        <Card title={u("assetPhotos")}>
          <div className="grid gap-3 md:grid-cols-2">
            <MediaBox name="shotOverview" title={u("shotOverview")} hint={u("shotOverviewHint")} prefix="asset" />
            <MediaBox name="shotLocation" title={u("shotLocation")} hint={u("shotLocationHint")} prefix="asset" />
          </div>
        </Card>
      </form>
    </div>
  );
}

/** 客户不在名单里：当场建（只要公司名）— the drop-down posts "new:<name>" for a customer typed on the spot. */
async function customerOf(v: string, actorCode: string): Promise<string> {
  if (!v.startsWith("new:")) return v;
  return (await createCustomerAtIntake({ actorCode, name: v.slice(4) })).id;
}
