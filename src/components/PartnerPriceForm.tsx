"use client";
/**
 * 价目表报价 (开发说明 §12.4), the partner's form: for each machine the specification and the repair items to tick; the
 * price of each item comes from the partner's own list in force, the total adds up as it is ticked. An item the list
 * does not carry is typed by hand (and one of ours confirms it). Freight is chosen once for the trip.
 */
import { useMemo, useState } from "react";
import { REPAIR_CHOICES, freightShares, hpOf, powerKw, priceOf, type MotorSpec, type PriceItem, type RepairChoice } from "@/lib/price-list";

type Line = { lineNo: number; description: string };
type Saved = { lineNo: number; spec?: MotorSpec; items?: { choice: string; label?: string; price: number; manual: boolean }[] };
type St = { cannot: boolean; kw: string; rpm: string; frame: string; bde: string; bnde: string; special: boolean; ticks: Partial<Record<RepairChoice, boolean>>; typed: Partial<Record<RepairChoice, string>>; others: { label: string; price: string }[] };
const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2 });

export function PartnerPriceForm({ lines, list, saved, freightSaved, cur, t }: { lines: Line[]; list: PriceItem[]; saved: Saved[]; freightSaved?: string; cur: string; t: Record<string, string> }) {
  const [st, setSt] = useState<St[]>(() => lines.map((l) => {
    const s = saved.find((x) => x.lineNo === l.lineNo), sp = s?.spec ?? {};
    const ticks: St["ticks"] = {}, typed: St["typed"] = {};
    for (const i of s?.items ?? []) if (i.choice !== "other") { ticks[i.choice as RepairChoice] = true; if (i.manual) typed[i.choice as RepairChoice] = String(i.price); }
    const others = (s?.items ?? []).filter((i) => i.choice === "other").map((i) => ({ label: i.label ?? "", price: String(i.price) }));
    return { cannot: saved.some((x) => x.items?.length) && !s?.items?.length, kw: sp.hp ? `${sp.hp}HP` : sp.powerKw ? String(sp.powerKw) : "", rpm: sp.rpm ? String(sp.rpm) : "", frame: sp.frame ?? "", bde: sp.bearingDe ?? "", bnde: sp.bearingNde ?? "", special: !!sp.special, ticks, typed, others: [...others, { label: "", price: "" }] };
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
      for (const c of REPAIR_CHOICES) { const p = priceOf(list, spec, c); rows[c] = p; if (s.ticks[c]) { if (p.price != null) sum += p.price; else { sum += Number(s.typed[c]) || 0; manual = true; } } }
      for (const o of s.others) if (o.label.trim() || Number(o.price) > 0) { sum += Number(o.price) || 0; manual = true; }
      const fr = shares[k++] ?? 0;
      return { rows, sum: Math.round((sum + fr) * 100) / 100, freight: fr, manual };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [st, freight, list]);
  const total = calc.reduce((a, c) => a + c.sum, 0), anyManual = calc.some((c) => c.manual);
  const inp = "mt-1 w-full rounded border px-2.5 py-2 text-base font-normal", lab = "block text-[13px] font-semibold";
  return (
    <div className="space-y-3" data-price-form>
      <input type="hidden" name="byList" value="1" /><input type="hidden" name="n" value={lines.length} />
      {lines.map((l, i) => { const s = st[i], c = calc[i]; return (
        <div key={l.lineNo} className="rounded-lg bg-[#F4F7FB] p-2.5" data-machine={l.lineNo}>
          <input type="hidden" name={`line${i}`} value={l.lineNo} />
          <div className="flex items-start justify-between gap-2"><div className="min-w-0 text-sm font-semibold">{l.lineNo}. <span className="font-normal">{l.description.slice(0, 90)}</span></div>
            <label className="flex shrink-0 items-center gap-2 text-sm"><input type="checkbox" name={`cannot${i}`} checked={s.cannot} onChange={(e) => up(i, (x) => ({ ...x, cannot: e.target.checked }))} className="h-5 w-5" />{t.cannot}</label></div>
          {!s.cannot && <>
            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <label className={lab}>{t.kw}<input name={`kw${i}`} value={s.kw} onChange={(e) => up(i, (x) => ({ ...x, kw: e.target.value }))} placeholder="7.5 / 10HP" className={inp} /></label>
              <label className={lab}>{t.rpm}<input name={`rpm${i}`} inputMode="numeric" value={s.rpm} onChange={(e) => up(i, (x) => ({ ...x, rpm: e.target.value }))} placeholder="1450" className={inp} /></label>
              <label className={lab}>{t.frame}<input name={`frame${i}`} value={s.frame} onChange={(e) => up(i, (x) => ({ ...x, frame: e.target.value }))} placeholder="Y2-132" className={inp} /></label>
              <label className={lab}>{t.bde}<input name={`bde${i}`} value={s.bde} onChange={(e) => up(i, (x) => ({ ...x, bde: e.target.value }))} placeholder="ZZ6308" className={inp} /></label>
              <label className={lab}>{t.bnde}<input name={`bnde${i}`} value={s.bnde} onChange={(e) => up(i, (x) => ({ ...x, bnde: e.target.value }))} placeholder="ZZ6208" className={inp} /></label>
            </div>
            <label className="mt-2 flex items-center gap-2 text-[13px]"><input type="checkbox" name={`special${i}`} checked={s.special} onChange={(e) => up(i, (x) => ({ ...x, special: e.target.checked }))} className="h-5 w-5" />{t.special}</label>
            <ul className="mt-2 divide-y divide-hair rounded border bg-white">{REPAIR_CHOICES.map((ch) => { const p = c.rows[ch], on = !!s.ticks[ch]; return (
              <li key={ch} className="flex flex-wrap items-center gap-2 px-2.5 py-2 text-sm">
                <label className="flex min-w-0 flex-1 items-center gap-2"><input type="checkbox" name={`tick${i}_${ch}`} checked={on} onChange={(e) => up(i, (x) => ({ ...x, ticks: { ...x.ticks, [ch]: e.target.checked } }))} className="h-5 w-5 shrink-0" /><span className="min-w-0"><span className="whitespace-nowrap">{t[`c_${ch}`]}</span>{p?.key ? <span className="ml-1 whitespace-nowrap text-xs text-navy/60">{p.key}</span> : null}</span></label>
                {p?.price != null ? <span className="font-semibold tabular-nums" data-list-price={ch}>{money(p.price)}</span>
                  : on ? <span className="ml-auto flex items-center gap-1.5"><span className="text-xs text-[#B26A00]">{t[p?.why === "NO_SPEC" ? "noSpec" : "notListed"]}</span><input name={`typed${i}_${ch}`} inputMode="decimal" value={s.typed[ch] ?? ""} onChange={(e) => up(i, (x) => ({ ...x, typed: { ...x.typed, [ch]: e.target.value } }))} placeholder={t.typeIt} className="w-28 rounded border px-2 py-1.5 text-right text-base" /></span>
                  : <span className="text-xs text-navy/50">{t[p?.why === "NO_SPEC" ? "noSpec" : "notListed"]}</span>}
              </li>); })}
              {s.others.map((o, k) => (
                <li key={`o${k}`} className="flex flex-wrap items-center gap-2 px-2.5 py-2 text-sm">
                  <input name={`ol${i}_${k}`} value={o.label} onChange={(e) => up(i, (x) => { const others = x.others.map((y, z) => (z === k ? { ...y, label: e.target.value } : y)); return { ...x, others: others[others.length - 1].label || others[others.length - 1].price ? [...others, { label: "", price: "" }] : others }; })} placeholder={t.other} className="min-w-0 flex-1 rounded border px-2 py-1.5 text-base" />
                  <input name={`op${i}_${k}`} inputMode="decimal" value={o.price} onChange={(e) => up(i, (x) => ({ ...x, others: x.others.map((y, z) => (z === k ? { ...y, price: e.target.value } : y)) }))} placeholder={t.typeIt} className="w-28 rounded border px-2 py-1.5 text-right text-base" />
                </li>))}
            </ul>
            <input type="hidden" name={`no${i}`} value={s.others.length} />
            <div className="mt-2 flex items-center justify-between text-sm"><span className="text-navy/70">{c.freight ? `${t.freightShare} ${money(c.freight)}` : ""}{c.manual ? <span className="ml-2 text-[#B26A00]">{t.manualSay}</span> : null}</span><b className="tabular-nums" data-machine-total>{cur} {money(c.sum)}</b></div>
          </>}
        </div>); })}
      {freights.length > 0 && <label className="block text-sm font-semibold">{t.freight}<select name="freight" value={freight} onChange={(e) => setFreight(e.target.value)} className={inp}><option value="">{t.freightNone}</option>{freights.map((f) => <option key={f.name} value={f.name}>{f.name} · {money(f.price)} / {f.unit}</option>)}</select></label>}
      <div className="flex items-center justify-between rounded-lg border border-navy/30 bg-white px-3 py-2.5"><span className="font-semibold">{t.total}</span><b className="text-lg tabular-nums" data-quote-total>{cur} {money(total)}</b></div>
      {anyManual && <p className="text-[13px] text-[#B26A00]">{t.manualNote}</p>}
    </div>
  );
}
