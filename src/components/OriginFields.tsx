/**
 * 籍贯 — the four boxes (朱总 2027-01-01): country (a list), province / state (free text with suggestions), city,
 * county / district. Country and province are required; the server checks again (`readOrigin`). `bare` draws the
 * boxes alone with their names as placeholders, for a row of a list; otherwise each box stands under its label.
 * In a row (`bare`) nothing is marked required in the browser — an empty row is not a contact — the server decides.
 */
import { ORIGIN_COUNTRIES, PROVINCE_HINTS, type Origin } from "@/lib/origin";
import { Field, inputCls } from "./ui";

export interface OriginLabels { country: string; province: string; city: string; district: string }

export function OriginFields({ prefix = "", locale, labels, value, bare, required = !bare }: { prefix?: string; locale: string; labels: OriginLabels; value?: Origin | null; bare?: boolean; required?: boolean }) {
  const list = `origin-provinces-${prefix || "x"}`;
  const name = (c: (typeof ORIGIN_COUNTRIES)[number]) => (locale === "zh" ? c[1] : locale === "th" ? c[3] : c[2]);
  const country = (
    <select name={`${prefix}oc`} defaultValue={value?.originCountry ?? ""} required={required} aria-label={labels.country} className={inputCls}>
      <option value="">{bare ? labels.country : "—"}</option>
      {ORIGIN_COUNTRIES.map((c) => <option key={c[0]} value={c[0]}>{name(c)}</option>)}
    </select>);
  const box = (key: "op" | "ocity" | "od", label: string, v: string | null | undefined, req: boolean, hints?: boolean) => (
    <input name={`${prefix}${key}`} defaultValue={v ?? ""} required={req} maxLength={80} list={hints ? list : undefined} placeholder={bare ? label : undefined} aria-label={label} className={inputCls} />);
  const province = box("op", labels.province, value?.originProvince, required, true), city = box("ocity", labels.city, value?.originCity, false), district = box("od", labels.district, value?.originDistrict, false);
  const hints = <datalist id={list}>{PROVINCE_HINTS.map((p) => <option key={p} value={p} />)}</datalist>;
  if (bare) return <>{country}{province}{city}{district}{hints}</>;
  return (
    <>
      <Field label={labels.country} required={required}>{country}</Field>
      <Field label={labels.province} required={required}>{province}</Field>
      <Field label={labels.city}>{city}</Field>
      <Field label={labels.district}>{district}</Field>
      {hints}
    </>
  );
}
