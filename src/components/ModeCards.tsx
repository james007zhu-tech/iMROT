"use client";
/**
 * 业务模式 cards on the new-order page (mockup business-modes-v0.1, approved 2026-11-09). One radio per mode; the
 * fields that only one mode needs appear under the cards: 维保 sub-type, 合作维修 reason. Modes not open yet are shown
 * disabled so people see the whole set. The inputs sit above the upload box, outside the form, so they name it (form=…).
 */
import { useEffect, useState } from "react";

export type ModeCard = { mode: string; name: string; sub: string; desc: string; floor: string; assetNote: string; open: boolean };
type Hint = { suggest: string | null; strong: boolean; why: string[]; partners: string | null };

/**
 * 谁来修 (朱总 2026-12-16): 维修 and 合作维修 are never picked for the person — no card is chosen until they choose, the
 * question is asked in words above the cards, and the evidence (what the machines are, the fault, how the same model went
 * before) is fetched as machines are picked and the fault is typed. The suggested card carries a tag; picking against a
 * strong suggestion says so, without stopping anyone.
 */
export function ModeCards({ form, cards, initial, kinds, labels, inputCls, hint0 }: {
  form: string; cards: ModeCard[]; initial: string; kinds: { value: string; label: string }[];
  labels: { kind: string; reason: string; reasonPh: string; soon: string; who: string; guide: string; suggested: string; suggest: string; none: string; against: string; pickFirst: string };
  inputCls: string; hint0?: Hint | null;
}) {
  const [mode, setMode] = useState(initial);
  const [hint, setHint] = useState<Hint | null>(hint0 ?? null);
  const [missing, setMissing] = useState(false); // saved with no card chosen: said once, above the cards
  const machine = (m: string) => m === "" || ["REPAIR", "PARTNER_REPAIR", "MAINTENANCE"].includes(m);
  // the machines and the fault on the form decide the evidence — read every 1.5 s, asked again only when they change
  useEffect(() => {
    if (!machine(initial)) return;
    let last = "", stop = false;
    const tick = async () => {
      const f = document.getElementById(form) as HTMLFormElement | null;
      if (!f || stop) return;
      const d = new FormData(f);
      const assets = [...new Set(d.getAll("assetCodes").map(String).filter(Boolean))].join(","), symptom = String(d.get("reportedSymptom") ?? "").slice(0, 400);
      const key = `${assets}|${symptom}`;
      if (key === last) return;
      last = key;
      if (!assets && !symptom) { setHint(hint0 ?? null); return; }
      try {
        const r = await fetch(`/api/service-orders/mode-hint?assets=${encodeURIComponent(assets)}&symptom=${encodeURIComponent(symptom)}`, { cache: "no-store" });
        if (r.ok && !stop) setHint(await r.json());
      } catch { /* the cards work without it */ }
    };
    const id = window.setInterval(tick, 1500);
    void tick();
    return () => { stop = true; window.clearInterval(id); };
  }, [form, initial, hint0]);
  // Machine modes and trade modes ask for different fields (asset + fault vs customer + SKU lines): the server renders those,
  // so switching to a mode with another form reloads with ?mode=; between machine modes only the small extra fields change.
  // Each non-machine mode has a form of its own (国内贸易, 国际贸易 with trade terms, 自动化项目 with the project card).
  const layout = (m: string) => (machine(m) ? "MACHINE" : m);
  const trade = (m: string) => layout(m) !== "MACHINE";
  const pick = (m: string) => {
    if (layout(m) === layout(initial)) return setMode(m);
    const q = new URLSearchParams(window.location.search);
    q.set("mode", m); q.set("pick", "1"); q.delete("error"); if (trade(m)) q.delete("asset");
    window.location.search = q.toString();
  };
  const pair = (m: string) => m === "REPAIR" || m === "PARTNER_REPAIR";
  const showWho = machine(initial) && cards.some((c) => pair(c.mode));
  const against = hint?.strong && hint.suggest && pair(mode) && mode !== hint.suggest;
  return (
    <div className="space-y-3">
      {showWho && (
        <div className="rounded-lg border-[1.5px] border-blue bg-blue/8 px-3 py-2 text-[13px] text-navy">
          <div className="text-[15px] font-bold">{labels.who}</div>
          <p>{labels.guide}</p>
          {hint && (hint.suggest || hint.why.length) ? (
            <div className="mt-1">
              <span className="font-semibold">{hint.suggest ? labels.suggest.replace("{mode}", cards.find((c) => c.mode === hint.suggest)?.name ?? hint.suggest) : labels.none}</span>
              {hint.why.length ? <span className="text-navy/80"> · {hint.why.join(" · ")}</span> : null}
              {hint.partners ? <span className="text-navy/80"> · {hint.partners}</span> : null}
            </div>
          ) : null}
        </div>
      )}
      {missing ? <p role="alert" className="rounded-lg border border-alert bg-alert/10 px-3 py-2 text-sm font-semibold text-alert-ink">{labels.pickFirst}</p> : null}
      {/* phone: six compact tiles, two across — the words of the chosen one are shown once, under them */}
      <div className="grid grid-cols-2 gap-2 md:grid-cols-3 md:gap-3">
        {cards.map((c) => (
          <label key={c.mode} className={`relative flex flex-col rounded-xl border-[1.5px] bg-white px-3 py-2.5 md:px-3.5 md:py-3 ${c.open ? "cursor-pointer" : "cursor-not-allowed opacity-60"} ${mode === c.mode ? "border-blue ring-3 ring-blue/15" : "border-navy/15"}`}>
            <input type="radio" form={form} name="mode" value={c.mode} checked={mode === c.mode} disabled={!c.open} required onInvalid={() => setMissing(true)} onChange={() => { setMissing(false); pick(c.mode); }} className="absolute right-3 top-3 size-4 accent-blue" />
            <span className="pr-6 text-base font-bold text-navy">{c.name}{showWho && hint?.suggest === c.mode ? <span className="ml-1.5 rounded-md bg-blue px-1.5 py-0.5 align-middle text-[11px] font-semibold text-white">{labels.suggested}</span> : null}</span>
            <span className="hidden text-[11px] text-navy/60 md:inline">{c.sub}</span>
            <span className="my-2 hidden min-h-9 text-[13px] text-navy/90 md:inline">{c.desc}</span>
            <span className="hidden flex-wrap gap-1.5 text-[11px] md:flex">
              <span className="rounded-md bg-tint px-1.5 py-0.5 text-navy">{c.floor}</span>
              <span className="rounded-md bg-tint px-1.5 py-0.5 text-navy">{c.assetNote}</span>
              {!c.open && <span className="rounded-md bg-alert/15 px-1.5 py-0.5 text-alert-ink">{labels.soon}</span>}
            </span>
          </label>
        ))}
      </div>
      {(() => { const c = cards.find((x) => x.mode === mode); return c ? <p className="rounded-lg bg-tint px-3 py-2 text-[13px] text-navy md:hidden">{c.desc} <span className="text-navy/60">· {c.floor} · {c.assetNote}</span></p> : null; })()}
      {against ? <p role="alert" className="rounded-lg border border-alert bg-alert/10 px-3 py-2 text-[13px] text-alert-ink">{labels.against.replace("{mode}", cards.find((c) => c.mode === hint!.suggest)?.name ?? "")}</p> : null}
      {mode === "MAINTENANCE" && (
        <label className="flex max-w-xs flex-col gap-1 text-[13px]"><span className="text-navy/80">{labels.kind}<span className="text-alert"> *</span></span>
          <select form={form} name="kind" className={inputCls}>{kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</select>
        </label>
      )}
      {mode === "PARTNER_REPAIR" && (
        <label className="flex flex-col gap-1 text-[13px]"><span className="text-navy/80">{labels.reason}<span className="text-alert"> *</span></span>
          <input form={form} name="partnerReason" required placeholder={labels.reasonPh} className={inputCls} />
        </label>
      )}
    </div>
  );
}
