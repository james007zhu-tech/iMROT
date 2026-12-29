"use client";
/**
 * 谁来修, per machine on the ERTH (流程简化 §2.3, 朱总 2026-12-19): the system's judgement from the MD's table is already
 * chosen; the receiver may change it — and then says why (a choice, plus a note for 其他). A machine for a partner
 * needs its photos on this ERTH: the partner's hand-over is made from them.
 */
import { useState } from "react";

type Route = "SELF" | "PARTNER";
export function RouteChoice({ names, def, partners, reasons, labels, carriers, me }: {
  names: { mode: string; partner: string; reason: string; note: string; delivAt: string; delivBy: string; delivCarrier: string };
  def: { mode: Route; partnerId: string | null; partnerName: string | null };
  partners: { id: string; name: string }[]; reasons: { v: string; l: string }[];
  labels: { title: string; self: string; partner: string; system: string; pickPartner: string; noPartner: string; why: string; note: string; photos: string; delivTitle: string; delivAt: string; delivBy: string; delivCarrier: string; delivChoose: string };
  /** 计划送货 (朱总 2026-12-29): asked as soon as the machine goes to a partner — the vehicles of the MD's list, who is filling the form */
  carriers: string[]; me: string;
}) {
  const [mode, setMode] = useState<Route>(def.mode);
  const [partner, setPartner] = useState(def.partnerId ?? "");
  const [reason, setReason] = useState("");
  const over = mode !== def.mode || (mode === "PARTNER" && !!def.partnerId && !!partner && partner !== def.partnerId);
  const pill = (m: Route, text: string) => (
    <label className={`flex min-h-11 flex-1 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-3 text-sm font-semibold ${mode === m ? "border-blue bg-blue/10 text-navy" : "border-navy/30 bg-white text-navy/80"}`}>
      <input type="radio" name={names.mode} value={m} checked={mode === m} onChange={() => setMode(m)} className="h-4 w-4" />{text}{def.mode === m && <span className="rounded bg-navy/10 px-1.5 py-0.5 text-[11px] font-normal text-navy/75">{labels.system}</span>}
    </label>
  );
  return (
    <div data-route className="mb-3 space-y-2 rounded-lg border border-blue/40 bg-blue/5 p-3 xl:mb-2 xl:space-y-1.5 xl:px-3 xl:py-2">
      <b className="text-sm text-navy">{labels.title}</b>
      <div className="flex flex-wrap gap-2">{pill("SELF", labels.self)}{pill("PARTNER", labels.partner)}
      {mode === "PARTNER" && <select name={names.partner} value={partner} onChange={(e) => setPartner(e.target.value)} data-search="" aria-label={labels.pickPartner} className="min-h-11 w-full rounded-md border bg-white px-2.5 py-2 text-sm xl:w-auto xl:min-w-[16rem] xl:flex-[2]">
          <option value="">{labels.noPartner}</option>{partners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>}</div>
      {mode === "PARTNER" && <p className="text-xs text-[#8A5200]">{labels.photos}</p>}
      {mode === "PARTNER" && <div data-delivery-plan className="rounded-lg border border-[#E8B15A] bg-[#FFF7E8] p-3">
        <b className="text-sm text-[#7A4300]">{labels.delivTitle}</b>
        <div className="mt-2 grid grid-cols-1 gap-2 md:grid-cols-3">
          <label className="text-xs font-semibold text-navy">{labels.delivAt}<input type="datetime-local" name={names.delivAt} required className="mt-1 min-h-11 w-full rounded-md border bg-white px-2.5 py-2 text-sm font-normal" /></label>
          <label className="text-xs font-semibold text-navy">{labels.delivBy}<input name={names.delivBy} required defaultValue={me} maxLength={80} className="mt-1 min-h-11 w-full rounded-md border bg-white px-2.5 py-2 text-sm font-normal" /></label>
          <label className="text-xs font-semibold text-navy">{labels.delivCarrier}{carriers.length
            ? <select name={names.delivCarrier} required defaultValue="" className="mt-1 min-h-11 w-full rounded-md border bg-white px-2.5 py-2 text-sm font-normal"><option value="" disabled>{labels.delivChoose}</option>{carriers.map((c) => <option key={c} value={c}>{c}</option>)}</select>
            : <input name={names.delivCarrier} required maxLength={40} className="mt-1 min-h-11 w-full rounded-md border bg-white px-2.5 py-2 text-sm font-normal" />}</label>
        </div>
      </div>}
      {over && <div className="space-y-2">
        <select name={names.reason} required value={reason} onChange={(e) => setReason(e.target.value)} aria-label={labels.why} className="w-full rounded-md border bg-white px-2.5 py-2 text-sm">
          <option value="">{labels.why}</option>{reasons.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}
        </select>
        <input name={names.note} required={reason === "OTHER"} placeholder={labels.note} maxLength={200} className="w-full rounded-md border bg-white px-2.5 py-2 text-sm" />
      </div>}
    </div>
  );
}
