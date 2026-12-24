"use client";
/**
 * 价目表报价 (开发说明 §12.4), the partner's form. 朱总 2026-12-24: "按照报价表的每一项内容下拉菜单选择，直接出报价，不用
 * 填数字；增加一项其它，可以覆盖未列出的部分" — everything the list carries is chosen from a menu made of the list itself:
 * the power, the poles, the frame, the two bearings, then the repair items one by one; each item shows the list's price
 * and the total adds up by itself. Nothing is typed except 其它: an item or a specification the list does not carry is
 * written there with its price (and one of ours confirms it). Freight is chosen once for the trip.
 */
import { useMemo, useState } from "react";
import { REPAIR_CHOICES, frameOf, freightShares, hpOf, powerKw, priceOf, type MotorSpec, type PriceItem, type RepairChoice } from "@/lib/price-list";

type Line = { lineNo: number; description: string };
type Saved = { lineNo: number; spec?: MotorSpec; items?: { choice: string; label?: string; price: number; manual: boolean }[] };
type St = { cannot: boolean; kw: string; rpm: string; frame: string; bde: string; bnde: string; special: boolean; ticks: Partial<Record<RepairChoice, boolean>>; typed: Partial<Record<RepairChoice, string>>; others: { label: string; price: string }[] };
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });

export function PartnerPriceForm({ lines, list, saved, freightSaved, cur, t }: { lines: Line[]; list: PriceItem[]; saved: Saved[]; freightSaved?: string; cur: string; t: Record<string, string> }) {
  const [st, setSt] = useState<St[]>(() => lines.map((l) => {
    const s = saved.find((x) => x.lineNo === l.lineNo), sp = s?.spec ?? {};
    const ticks: St["ticks"] = {}, typed: St["typed"] = {};
    // an item of a choice that was priced by hand before comes back as an 其它 row, in words
    for (const i of s?.items ?? []) if (i.choice !== "other" && !i.manual) ticks[i.choice as RepairChoice] = true;
    const others = (s?.items ?? []).filter((i) => i.choice === "other" || i.manual).map((i) => ({ label: i.choice === "other" ? i.label ?? "" : t[`c_${i.choice}`] ?? i.choice, price: String(i.price) }));
    // what the file or an earlier quote carries is shown as the list writes it, so the menu finds it
    const kwOf = sp.powerKw ? list.find((x) => x.group === "rewind" && Math.abs(Number(x.keyValue) - sp.powerKw!) < 1e-6)?.keyValue ?? String(sp.powerKw) : "";
    const fr = frameOf(sp.frame), frame = fr ? `${fr.series}-${fr.size}` : sp.frame ?? "";
    const flat = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, ""), bearing = (v?: string | null) => { if (!v) return ""; const f = new Set([flat(v), flat(v.replace(/^(\d{4})\s*-?\s*(ZZ)$/i, "$2$1"))]); return list.find((x) => x.group === "bearing" && f.has(flat(x.keyValue)))?.keyValue ?? v; };
    return { cannot: saved.some((x) => x.items?.length) && !s?.items?.length, kw: kwOf, rpm: sp.rpm ? String(sp.rpm) : "", frame, bde: bearing(sp.bearingDe), bnde: bearing(sp.bearingNde), special: !!sp.special, ticks, typed, others: [...others, { label: "", price: "" }] };
  }));
  const freights = list.filter((i) => i.group === "freight");
  const [freight, setFreight] = useState(freightSaved ?? "");
  const up = (i: number, f: (s: St) => St) => setSt((all) => all.map((s, k) => (k === i ? f(s) : s)));
  const specOf = (s: St): MotorSpec => ({ powerKw: powerKw(s.kw), hp: hpOf(s.kw), rpm: Number(s.rpm) || null, frame: s.frame || null, bearingDe: s.bde || null, bearingNde: s.bnde || null, special: s.special });
  const calc = useMemo(() => {
    const repaired = st.filter((s) => !s.cannot).length;
    const shares = freightShares(freights.find((f) => f.name === freight)?.price ?? 0, repaired);
    let k = 0;
    return st.map((s) => {
      if (s.cannot) return { rows: {} as Record<string, ReturnType<typeof priceOf>>, sum: 0, freight: 0, manual: false };
      const spec = specOf(s), rows: Record<string, ReturnType<typeof priceOf>> = {};
      let sum = 0, manual = false;
      for (const c of REPAIR_CHOICES) { const p = priceOf(list, spec, c); rows[c] = p; if (s.ticks[c] && p.price != null) sum += p.price; }
      for (const o of s.others) if (o.label.trim() || Number(o.price) > 0) { sum += Number(o.price) || 0; manual = true; }
      const fr = shares[k++] ?? 0;
      return { rows, sum: Math.round((sum + fr) * 100) / 100, freight: fr, manual };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, freight, list]);
  const total = calc.reduce((a, c) => a + c.sum, 0), anyManual = calc.some((c) => c.manual);
  const inp = "mt-1 w-full rounded border bg-white px-2.5 py-2 text-base font-normal", lab = "block text-[13px] font-semibold";
  // the menus are the list itself: only what it prices can be chosen
  const opts = useMemo(() => {
    const uniq = <T,>(a: T[]) => [...new Set(a)];
    const rew = list.filter((i) => i.group === "rewind");
    const kws = uniq(rew.map((i) => i.keyValue)).sort((a, b) => Number(a) - Number(b)).map((v) => ({ v, hp: rew.find((i) => i.keyValue === v && i.hp)?.hp ?? "" }));
    const cols = new Set(rew.map((i) => (i.poles ?? "").toUpperCase()));
    const poles = [...(cols.has("4P") ? [["2900", "2P"], ["1450", "4P"]] : []), ...(cols.has("6P") ? [["960", "6P"]] : [])];
    const frames = uniq(list.filter((i) => ["fan", "terminal_post", "terminal_box", "fan_cover", "end_cover"].includes(i.group) && i.frameSeries).map((i) => `${(i.frameSeries ?? "").toUpperCase()}-${i.keyValue}`)).sort((a, b) => a.split("-")[0].localeCompare(b.split("-")[0]) || Number(a.split("-")[1]) - Number(b.split("-")[1]));
    const bearings = uniq(list.filter((i) => i.group === "bearing").map((i) => i.keyValue)).sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    return { kws, poles, frames, bearings };
  }, [list]);
  const rpmOf = (v: string) => { const n = Number(v); return !n ? "" : n >= 2600 ? "2900" : n >= 1300 ? "1450" : n >= 850 ? "960" : v; };
  /** a menu of the list's values; a value the machine's file already carries but the list does not stays visible (it is then priced under 其它) */
  const pick = (i: number, name: string, value: string, set: (v: string) => void, options: [string, string][], label: string) => (
    <label className={lab}>{label}<select name={`${name}${i}`} value={value} onChange={(e) => set(e.target.value)} className={inp} data-pick={name}>
      <option value="">{t.pick}</option>{options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      {value && !options.some(([v]) => v === value) && <option value={value}>{value} · {t.notListed}</option>}
    </select></label>);
  return (
    <div className="space-y-3" data-price-form>
      <input type="hidden" name="byList" value="1" /><input type="hidden" name="n" value={lines.length} />
      {lines.map((l, i) => { const s = st[i], c = calc[i]; const chosen = REPAIR_CHOICES.filter((ch) => s.ticks[ch]); const shown = s.others.slice(0, -1); return (
        <div key={l.lineNo} className="rounded-lg bg-[#F4F7FB] p-2.5" data-machine={l.lineNo}>
          <input type="hidden" name={`line${i}`} value={l.lineNo} />
          <div className="flex items-start justify-between gap-2"><div className="min-w-0 text-sm font-semibold">{l.lineNo}. <span className="font-normal">{l.description.slice(0, 90)}</span></div>
            <label className="flex shrink-0 items-center gap-2 text-sm"><input type="checkbox" name={`cannot${i}`} checked={s.cannot} onChange={(e) => up(i, (x) => ({ ...x, cannot: e.target.checked }))} className="h-5 w-5" />{t.cannot}</label></div>
          {!s.cannot && <>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              {pick(i, "kw", s.kw, (v) => up(i, (x) => ({ ...x, kw: v })), opts.kws.map((k) => [k.v, `${k.v} kW${k.hp ? ` · ${k.hp}` : ""}`]), t.kw)}
              {pick(i, "rpm", rpmOf(s.rpm), (v) => up(i, (x) => ({ ...x, rpm: v })), opts.poles.map(([v, p]) => [v, p]), t.poles)}
              {pick(i, "frame", s.frame, (v) => up(i, (x) => ({ ...x, frame: v })), opts.frames.map((f) => [f, f]), t.frame)}
              {pick(i, "bde", s.bde, (v) => up(i, (x) => ({ ...x, bde: v })), opts.bearings.map((b) => [b, b]), t.bde)}
              {pick(i, "bnde", s.bnde, (v) => up(i, (x) => ({ ...x, bnde: v })), opts.bearings.map((b) => [b, b]), t.bnde)}
            </div>
            <label className="mt-2 flex items-center gap-2 text-[13px]"><input type="checkbox" name={`special${i}`} checked={s.special} onChange={(e) => up(i, (x) => ({ ...x, special: e.target.checked }))} className="h-5 w-5" />{t.special}</label>
            <ul className="mt-2 divide-y divide-hair rounded border bg-white" data-items>
              {chosen.map((ch) => { const p = c.rows[ch]; return (
                <li key={ch} className="flex items-center gap-2 px-2.5 py-2 text-sm" data-item={ch}>
                  <input type="hidden" name={`tick${i}_${ch}`} value="on" />
                  <span className="min-w-0 flex-1"><span className="whitespace-nowrap">{t[`c_${ch}`]}</span>{p?.key ? <span className="ml-1 whitespace-nowrap text-xs text-navy/60">{p.key}</span> : null}</span>
                  {p?.price != null ? <span className="font-semibold tabular-nums" data-list-price={ch}>{money(p.price)}</span> : <span className="text-xs text-[#B26A00]" data-no-price>{t.useOther}</span>}
                  <button type="button" aria-label={t.remove} onClick={() => up(i, (x) => ({ ...x, ticks: { ...x.ticks, [ch]: false } }))} className="h-8 w-8 shrink-0 rounded border text-navy/70">×</button>
                </li>); })}
              {shown.map((o, k) => (
                <li key={`o${k}`} className="flex flex-wrap items-center gap-2 px-2.5 py-2 text-sm" data-other>
                  <input name={`ol${i}_${k}`} value={o.label} onChange={(e) => up(i, (x) => ({ ...x, others: x.others.map((y, z) => (z === k ? { ...y, label: e.target.value } : y)) }))} placeholder={t.other} className="min-w-0 flex-1 rounded border px-2 py-1.5 text-base" />
                  <input name={`op${i}_${k}`} inputMode="decimal" value={o.price} onChange={(e) => up(i, (x) => ({ ...x, others: x.others.map((y, z) => (z === k ? { ...y, price: e.target.value } : y)) }))} placeholder={t.typeIt} className="w-28 rounded border px-2 py-1.5 text-right text-base" />
                  <button type="button" aria-label={t.remove} onClick={() => up(i, (x) => ({ ...x, others: x.others.filter((_, z) => z !== k) }))} className="h-8 w-8 shrink-0 rounded border text-navy/70">×</button>
                </li>))}
              {/* 朱总 2026-12-24 "下拉菜单做到可以多选，一次勾选多个维修项目": the menu stays open while items are ticked */}
              <li className="px-2.5 py-2">
                <details className="group" data-add-item>
                  <summary className="flex cursor-pointer list-none items-center justify-between rounded border bg-white px-2.5 py-2 text-base font-semibold text-blue [&::-webkit-details-marker]:hidden"><span>＋ {t.addItem}{chosen.length + shown.length ? ` · ${chosen.length + shown.length}` : ""}</span><span className="text-navy/60 group-open:rotate-180">⌄</span></summary>
                  <div className="mt-1 rounded border bg-white shadow-sm" data-item-menu>
                    {REPAIR_CHOICES.map((ch) => { const p = c.rows[ch], off = p?.price == null; return (
                      <label key={ch} className={`flex items-center gap-2.5 border-b border-hair px-2.5 py-2 text-sm ${off ? "text-navy/45" : "cursor-pointer hover:bg-[#F4F7FB]"}`} data-choice={ch}>
                        <input type="checkbox" className="h-5 w-5 shrink-0" checked={!!s.ticks[ch] && !off} disabled={off} onChange={(e) => up(i, (x) => ({ ...x, ticks: { ...x.ticks, [ch]: e.target.checked } }))} />
                        <span className="min-w-0 flex-1">{t[`c_${ch}`]}{p?.key ? <span className="ml-1 text-xs text-navy/60">{p.key}</span> : null}</span>
                        <span className="whitespace-nowrap tabular-nums">{off ? <span className="text-xs">{t[p?.why === "NO_SPEC" ? "noSpec" : "notListed"]}</span> : money(p!.price!)}</span>
                      </label>); })}
                    <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                      <button type="button" data-add-other onClick={() => up(i, (x) => ({ ...x, others: [...x.others.slice(0, -1), { label: "", price: "" }, { label: "", price: "" }] }))} className="rounded border px-3 py-1.5 text-sm font-semibold text-blue">＋ {t.otherItem}</button>
                      <button type="button" data-menu-done onClick={(e) => e.currentTarget.closest("details")?.removeAttribute("open")} className="rounded bg-navy px-4 py-1.5 text-sm font-semibold text-white">{t.done}</button>
                    </div>
                  </div>
                </details>
              </li>
            </ul>
            <input type="hidden" name={`no${i}`} value={shown.length} />
            <div className="mt-2 flex items-center justify-between text-sm"><span className="text-navy/70">{c.freight ? `${t.freightShare} ${money(c.freight)}` : ""}{c.manual ? <span className="ml-2 text-[#B26A00]">{t.manualSay}</span> : null}</span><b className="tabular-nums" data-machine-total>{cur} {money(c.sum)}</b></div>
          </>}
        </div>); })}
      {freights.length > 0 && <label className="block text-sm font-semibold">{t.freight}<select name="freight" value={freight} onChange={(e) => setFreight(e.target.value)} className={inp}><option value="">{t.freightNone}</option>{freights.map((f) => <option key={f.name} value={f.name}>{f.name} · {money(f.price)} / {f.unit}</option>)}</select></label>}
      <div className="flex items-center justify-between rounded-lg border border-navy/30 bg-white px-3 py-2.5"><span className="font-semibold">{t.total}</span><b className="text-lg tabular-nums" data-quote-total>{cur} {money(total)}</b></div>
      {anyManual && <p className="text-[13px] text-[#B26A00]">{t.manualNote}</p>}
    </div>
  );
}
