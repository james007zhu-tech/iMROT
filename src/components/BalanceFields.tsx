"use client";
/**
 * 动平衡的一组数据 (朱总 2026-12-29: "动平衡不是只有 1 个数，而是一组数据，模版要改专业"). The same block on the partner's
 * "完成维修" form and on our own acceptance: tick "做了动平衡" and the record of a balancing machine is asked — grade G,
 * rotor mass, service speed, balancing speed, and for each correction plane the unbalance before and after with its
 * angle. What is permitted is worked out as the figures are typed (ISO 21940-11: U_per = 9549 · G · m / n) and each
 * plane says at once whether it is within it. Posts `balanced` and the `bal…` fields read by readMeasures.
 */
import { useState } from "react";
import { BALANCE_GRADES, balancePermitted, type Balance } from "@/lib/partner-accept";

export type BalanceLabels = { done: string; title: string; grade: string; mass: string; rated: string; speed: string; planes: string; one: string; two: string; plane1: string; plane2: string; initial: string; residual: string; angle: string; permitted: string; permittedNeeds: string; ok: string; over: string };
export function BalanceFields({ labels, defaults, checked = false, inputClass, labelClass }: { labels: BalanceLabels; defaults?: Balance | null; checked?: boolean; inputClass: string; labelClass: string }) {
  const [on, setOn] = useState(checked);
  const [b, setB] = useState<Record<string, string>>(() => Object.fromEntries(Object.entries(defaults ?? {}).map(([k, v]) => [k, String(v)])));
  const set = (k: string) => (e: { target: { value: string } }) => setB((x) => ({ ...x, [k]: e.target.value }));
  const n = (k: string) => { const v = Number((b[k] ?? "").replace(/,/g, "")); return (b[k] ?? "").trim() !== "" && Number.isFinite(v) ? v : undefined; };
  const planes = b.planes === "1" ? 1 : 2;
  const per = balancePermitted({ grade: n("grade"), mass: n("mass"), ratedSpeed: n("ratedSpeed"), planes });
  const verdict = (k: string) => { const r = n(k); return per && r != null ? r <= per.perPlane + 1e-9 : null; };
  const num = (name: string, k: string, label: string, required: boolean, step = "any") => (
    <label className={labelClass}>{label}<input name={name} type="number" inputMode="decimal" min="0" step={step} required={required} value={b[k] ?? ""} onChange={set(k)} className={inputClass} /></label>);
  const plane = (p: 1 | 2) => { const ok = verdict(`p${p}Residual`); return (
    <div className="rounded-lg border border-navy/15 bg-white p-2" data-balance-plane={p}>
      <div className="mb-1 flex items-center gap-2 text-sm font-semibold text-navy">{p === 1 ? labels.plane1 : labels.plane2}{ok != null && <span data-balance-verdict={ok ? "ok" : "over"} className={`rounded px-1.5 py-0.5 text-[11px] font-bold ${ok ? "bg-[#E3F4EA] text-[#1F7A45]" : "bg-[#FDE8E6] text-[#B3261E]"}`}>{ok ? `✓ ${labels.ok}` : `✗ ${labels.over}`}</span>}</div>
      <div className="grid grid-cols-3 gap-2">
        {num(`balP${p}i`, `p${p}Initial`, labels.initial, false)}
        {num(`balP${p}r`, `p${p}Residual`, labels.residual, true)}
        <label className={labelClass}>{labels.angle}<input name={`balP${p}a`} type="number" inputMode="decimal" min="0" max="360" step="any" value={b[`p${p}Angle`] ?? ""} onChange={set(`p${p}Angle`)} className={inputClass} /></label>
      </div>
    </div>); };
  return (
    <div className="col-span-full space-y-2" data-balance>
      <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" name="balanced" checked={on} onChange={(e) => setOn(e.target.checked)} className="h-5 w-5" />{labels.done}</label>
      {on && <div className="space-y-2 rounded-lg border border-blue/40 bg-[#F7FAFE] p-2.5" data-balance-set>
        <div className="text-sm font-semibold text-navy">{labels.title}</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          <label className={labelClass}>{labels.grade}<select name="balGrade" required value={b.grade ?? ""} onChange={set("grade")} className={inputClass}><option value="" disabled>—</option>{BALANCE_GRADES.map((g) => <option key={g} value={g}>G {g}</option>)}</select></label>
          {num("balMass", "mass", labels.mass, true)}
          {num("balRated", "ratedSpeed", labels.rated, true, "1")}
          {num("balSpeed", "speed", labels.speed, true, "1")}
          <label className={labelClass}>{labels.planes}<select name="balPlanes" value={String(planes)} onChange={set("planes")} className={inputClass}><option value="2">{labels.two}</option><option value="1">{labels.one}</option></select></label>
        </div>
        <p className="text-[13px] text-navy/80" data-balance-permitted>{per ? labels.permitted.replace("{total}", per.total.toFixed(1)).replace("{per}", per.perPlane.toFixed(1)) : labels.permittedNeeds}</p>
        <div className="grid gap-2 lg:grid-cols-2">{plane(1)}{planes === 2 && plane(2)}</div>
      </div>}
    </div>
  );
}
