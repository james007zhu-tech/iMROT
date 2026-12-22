"use client";
/**
 * 保存失败不得丢单 (需求清单 v3 P0-05). Every form a person is filling in is copied to this browser — ten seconds after
 * the last keystroke at the latest, and at the moment of saving. When a save does not arrive (the network dropped, the
 * server did not answer, a release was going on), nothing typed is lost:
 *   · the failure screen (app/(app)/error.tsx) sends the person back to the form with everything in it;
 *   · opening the same page again — even after closing the browser — offers the draft: 恢复 / 丢掉.
 * A draft is dropped once its form has been saved (the app moved on, or came back with ✓). Passwords and files are never
 * kept.
 *
 * 草稿箱 (朱总 2026-12-03 "填了一半的单子保存之后，在哪里找？"): what is kept here is also sent to the server
 * (/api/drafts), so the drafts box at the top right lists it and another device can offer it; the server's copy goes
 * whenever the browser's does. When the network is down the browser's copy alone carries on, as before.
 */
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

type Values = Record<string, string | boolean | string[]>;
type Draft = { at: number; values: Values; /** the server holds this very draft too (so: gone there = saved or dropped on another device) */ up?: boolean };
const PREFIX = "dcit-draft:", PENDING = "dcit-draft-pending", RESTORE = "dcit-draft-restore", FAILED = "dcit-draft-failed"; // FAILED: set by the failure screens
const MAX_AGE = 7 * 86400000;
/** The server's copy: best effort, never in the way of the form. */
const sent = new Map<string, string>();
function push(key: string, path: string, d: Draft) {
  const body = JSON.stringify(d.values); if (sent.get(key) === body) return; sent.set(key, body);
  const title = (document.querySelector("main h1")?.textContent ?? document.title ?? "").replace(/\s+/g, " ").trim();
  void fetch("/api/drafts", { method: "PUT", keepalive: body.length < 60_000, headers: { "content-type": "application/json" }, body: JSON.stringify({ key, path, title, values: d.values }) })
    .then((r) => { if (!r.ok) { sent.delete(key); return; } try { const now = JSON.parse(localStorage.getItem(key) ?? "null") as Draft | null; if (now && now.at === d.at) localStorage.setItem(key, JSON.stringify({ ...now, up: true })); } catch { /* ignore */ } })
    .catch(() => sent.delete(key));
}
function forget(key: string) { sent.delete(key); void fetch(`/api/drafts?key=${encodeURIComponent(key)}`, { method: "DELETE", keepalive: true }).catch(() => undefined); }

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
function fields(form: HTMLFormElement): Field[] {
  return (Array.from(form.elements) as Field[]).filter((el) => !!el.name && !el.name.startsWith("$") && !(el instanceof HTMLButtonElement)
    && !["submit", "button", "reset", "image", "file", "password"].includes((el as HTMLInputElement).type));
}
/** Forms worth keeping: something a person types into — not a search box, not a one-button action. */
function keepable(form: HTMLFormElement) {
  if (form.dataset.nodraft != null || (form.getAttribute("method") ?? "").toLowerCase() === "get" || form.getAttribute("action") === "/search") return false;
  return fields(form).filter((el) => (el as HTMLInputElement).type !== "hidden").length >= 2;
}
/**
 * 派修单 v5 P0-5: one draft per form *and* per document. A page with a form on every row (应付: one payment form per
 * invoice) used to key them by position, so a draft came back in whichever row now stood at that position. The key is
 * the form's id, else what its hidden fields say it is about (invoice id, document number), else its position.
 */
function identity(form: HTMLFormElement, i: number) {
  const own = form.getAttribute("id"); // not form.id: a field named "id" shadows it, and every payment form then shared one draft (2026-11-18)
  if (own) return own;
  const hid = (Array.from(form.elements) as HTMLInputElement[]).filter((el) => el.type === "hidden" && !!el.name && !el.name.startsWith("$") && !!el.value).map((el) => `${el.name}=${el.value}`);
  return hid.length ? `h:${hid.join("&").slice(0, 200)}` : `#${i}`;
}
const keyOf = (path: string, form: HTMLFormElement, i: number) => `${PREFIX}${path}:${identity(form, i)}`;
/** A form that carries money is never filled in by itself: the person is shown the draft and decides (v5 P0-5). */
const MONEY = /amount|gross|paid|cash|price|total|wht/i;
const isMoney = (form: HTMLFormElement) => form.dataset.money != null || fields(form).some((el) => ((el as HTMLInputElement).type === "number" || (el as HTMLInputElement).inputMode === "decimal") && MONEY.test(el.name));
/**
 * Boxes that share a name (附加角色 extra = HR, FIN, PUR …; one column of the menu table) are a group: the draft keeps
 * WHICH of them are ticked. 2026-12-14 (朱总: saved as ENG + PUR, the card still showed every role): the group used to be kept as one true/false
 * — the last box's — and putting the draft back ticked every box of the group; pressing 保存 then would have given all.
 */
const groups = (form: HTMLFormElement) => { const n = new Map<string, number>(); for (const el of fields(form)) if ((el as HTMLInputElement).type === "checkbox") n.set(el.name, (n.get(el.name) ?? 0) + 1); return new Set([...n].filter(([, c]) => c > 1).map(([k]) => k)); };
function read(form: HTMLFormElement): Values {
  const v: Values = {}, group = groups(form);
  for (const el of fields(form)) {
    const t = (el as HTMLInputElement).type;
    if (t === "radio") { if ((el as HTMLInputElement).checked) v[el.name] = el.value; continue; }
    if (t === "checkbox" && group.has(el.name)) { const a = (v[el.name] as string[] | undefined) ?? []; if ((el as HTMLInputElement).checked) a.push(el.value); v[el.name] = a; continue; }
    v[el.name] = t === "checkbox" ? (el as HTMLInputElement).checked : el.value;
  }
  return v;
}
/** Put the values back so that React-controlled fields notice too (native setter + the events React listens to). */
function write(form: HTMLFormElement, values: Values, again = true) {
  // a field the draft holds may sit behind a pencil that has not been pressed yet (the hand-set rate of a payment):
  // press it, and write once more when the field is there
  if (again) { const have = new Set(fields(form).map((el) => el.name)); const opener = form.querySelector<HTMLElement>("[data-draft-open]");
    if (opener && Object.keys(values).some((k) => !have.has(k) && values[k] !== "")) { setTimeout(() => { form.querySelector<HTMLElement>("[data-draft-open]")?.click(); setTimeout(() => write(form, values, false), 60); }, 60); } }
  for (const el of fields(form)) {
    if (!(el.name in values)) continue;
    const t = (el as HTMLInputElement).type, want = values[el.name];
    if (t === "checkbox" || t === "radio") {
      // a group comes back box by box; a group kept the old way (one true/false for all) is not put back at all
      if (t === "checkbox" && Array.isArray(want) === false && groups(form).has(el.name)) continue;
      const on = Array.isArray(want) ? want.includes(el.value) : t === "checkbox" ? want === true : el.value === want;
      if ((el as HTMLInputElement).checked !== on) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "checked")?.set?.call(el, on); el.dispatchEvent(new Event("click", { bubbles: true })); }
      continue;
    }
    if (el.value === String(want)) continue;
    const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(el, String(want));
    el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true }));
  }
}

export function DraftKeeper({ labels }: { labels: { found: string; drop: string; offer: string; restore: string; check: string } }) {
  const path = usePathname(), search = useSearchParams().toString();
  const [offer, setOffer] = useState<{ key: string; at: number }[]>([]);

  useEffect(() => {
    const sp = new URLSearchParams(search), failed = sp.has("error");
    // where the drafts box sends the person back to: this page, without the ✓ / error of the last save
    const q = new URLSearchParams(search); q.delete("error"); q.delete("ok");
    const here = path + (q.toString() ? `?${q}` : "");
    // 朱总 2026-12-22 ("从 ERTH 建立新报价，已经有了 ATH 和 CTH 的信息，为什么还让我填这几个字段？"): a draft belonged to the
    // page, not to what the page was opened FOR — so the half-filled order of another machine came back by itself over
    // the machine, customer and plant the receiving note had just brought. What the address says the form is about is
    // part of the draft's name: another machine, another note, another customer is another draft.
    const about = ["asset", "erth", "customer", "doc"].map((k) => (sp.get(k) ? `${k}=${sp.get(k)}` : "")).filter(Boolean).join("&");
    const spot = about ? `${path}?${about}` : path;
    // drafts of this page kept from another device: fetched while the page settles, used only where this browser has none (or an older one)
    const remote: Promise<{ key: string; at: number; values: Values }[] | null> = fetch(`/api/drafts?path=${encodeURIComponent(path)}`).then((r) => (r.ok ? r.json() : null)).then((j) => (j ? j.drafts ?? [] : null)).catch(() => null);
    let back = false;
    try {
      back = sessionStorage.getItem(RESTORE) === "1" || localStorage.getItem(FAILED) === "1"; sessionStorage.removeItem(RESTORE); localStorage.removeItem(FAILED);
      // the save that was under way arrived: the app moved on, or came back to the same page with ✓
      // A save was under way and the app has loaded a page again without an error and without the failure screen: it
      // arrived. Its draft goes (v4 P1-05: a saved receipt kept offering its draft, an invitation to enter it twice).
      const pending = JSON.parse(localStorage.getItem(PENDING) ?? "null") as { key: string; path: string } | null;
      if (pending && !failed && !back) { localStorage.removeItem(pending.key); localStorage.removeItem(PENDING); forget(pending.key); }
      for (let i = localStorage.length - 1; i >= 0; i--) { // old drafts go
        const k = localStorage.key(i); if (!k?.startsWith(PREFIX)) continue;
        const d = JSON.parse(localStorage.getItem(k) ?? "null") as Draft | null; if (!d || Date.now() - d.at > MAX_AGE) localStorage.removeItem(k);
      }
    } catch { return; }

    const dirty = new Set<HTMLFormElement>();
    const forms = () => Array.from(document.forms).filter(keepable);
    // 财神爷 2026-11-18: what a form shows when the page opens is not a draft. Each form's opening values are remembered;
    // a form that is back at them has no draft (and one that was saved earlier is removed).
    const initial = new WeakMap<HTMLFormElement, string>();
    const snap = (form: HTMLFormElement) => JSON.stringify(read(form));
    const save = (form: HTMLFormElement, up = true) => { try {
      const key = keyOf(spot, form, Array.from(document.forms).indexOf(form)), now = snap(form);
      if (initial.has(form) && initial.get(form) === now) { if (localStorage.getItem(key)) forget(key); localStorage.removeItem(key); return; }
      const d: Draft = { at: Date.now(), values: read(form) };
      localStorage.setItem(key, JSON.stringify(d));
      if (up) push(key, here, d); // not at the moment of saving: the save is about to remove the draft, and a late copy must not bring it back
    } catch { /* storage full or off */ } };

    // a money form: a strip at its top — 有 10:00 的草稿 · 恢复 / 丢掉. Nothing is filled in until 恢复 is pressed;
    // after that the form is marked 已恢复草稿，请核对金额.
    const strips: HTMLElement[] = [];
    const hm = (at: number) => { const t = new Date(at); return `${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")}`; };
    const ask = (form: HTMLFormElement, key: string, d: Draft) => {
      const strip = document.createElement("div");
      strip.className = "mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-3 py-1.5 text-xs text-[#7A4A00]";
      strip.setAttribute("role", "status"); strip.dataset.draftStrip = "1";
      const say = document.createElement("span"); say.textContent = labels.offer.replace("{time}", hm(d.at));
      const mk = (text: string) => { const b = document.createElement("button"); b.type = "button"; b.textContent = text; b.className = "whitespace-nowrap rounded-lg border border-navy/40 bg-white px-2.5 py-1"; return b; };
      const yes = mk(labels.restore), no = mk(labels.drop);
      yes.onclick = () => { write(form, d.values); dirty.add(form); window.dispatchEvent(new CustomEvent("draft-restored", { detail: form.id })); say.textContent = labels.check; say.className = "font-semibold"; yes.remove(); form.style.outline = "2px solid #E6A23C"; form.style.outlineOffset = "4px"; form.style.borderRadius = "8px"; };
      // 丢掉: the draft is removed for good — it lives only in this browser — the form goes back to what the page opened
      // with, and it is not kept again until the person changes something
      no.onclick = () => { try { localStorage.removeItem(key); } catch { /* ignore */ } forget(key); dirty.delete(form); const was = initial.get(form); if (was && snap(form) !== was) write(form, JSON.parse(was)); form.style.outline = ""; strip.remove(); };
      strip.append(say, yes, no); form.prepend(strip); strips.push(strip);
    };

    // what was left behind on this page
    let gone = false;
    const t0 = setTimeout(async () => {
      const far = await Promise.race([remote, new Promise<null>((r) => setTimeout(() => r(null), 800))]);
      if (gone) return;
      if (far) try {
        for (const d of far) { const mine = JSON.parse(localStorage.getItem(d.key) ?? "null") as Draft | null; if (!mine || mine.at < d.at) { localStorage.setItem(d.key, JSON.stringify({ at: d.at, values: d.values, up: true } satisfies Draft)); sent.set(d.key, JSON.stringify(d.values)); } }
        // a draft of this page the server once held and no longer does was saved, or dropped, on another device: it goes here too
        for (let i = localStorage.length - 1; i >= 0; i--) { const k = localStorage.key(i); if (!k?.startsWith(`${PREFIX}${spot}:`) || far.some((d) => d.key === k)) continue; const mine = JSON.parse(localStorage.getItem(k) ?? "null") as Draft | null; if (mine?.up) localStorage.removeItem(k); }
      } catch { /* storage off */ }
      const found: { key: string; at: number }[] = [];
      for (const form of forms()) {
        initial.set(form, snap(form));
        const key = keyOf(spot, form, Array.from(document.forms).indexOf(form));
        let d: Draft | null = null; try { d = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { /* ignore */ }
        if (!d) continue;
        if (JSON.stringify(d.values) === initial.get(form)) { try { localStorage.removeItem(key); } catch { /* ignore */ } forget(key); continue; } // only the opening values: not a draft
        // 需求清单 v4 V4-P0-13: the draft comes back by itself — after a failed save, after a refresh, after closing the
        // browser — and the banner says so, with 丢掉 for the person who wants the empty form.
        if (isMoney(form)) { ask(form, key, d); continue; }
        write(form, d.values); dirty.add(form); window.dispatchEvent(new CustomEvent("draft-restored", { detail: form.id }));
        found.push({ key, at: d.at });
      }
      setOffer(found);
    }, 300); // after the page's own fields have mounted

    let timer: ReturnType<typeof setTimeout> | undefined;
    const onInput = (e: Event) => {
      const form = (e.target as HTMLElement | null)?.closest?.("form") as HTMLFormElement | null;
      if (!form || !keepable(form) || !e.isTrusted) return;
      if (!initial.has(form)) initial.set(form, "");
      dirty.add(form);
      clearTimeout(timer); timer = setTimeout(() => dirty.forEach((f) => save(f)), 2000);
    };
    const every = setInterval(() => dirty.forEach((f) => save(f)), 10000);
    const onSubmit = (e: Event) => {
      const form = e.target as HTMLFormElement;
      if (!keepable(form)) return;
      save(form, false);
      try { localStorage.setItem(PENDING, JSON.stringify({ key: keyOf(spot, form, Array.from(document.forms).indexOf(form)), path })); } catch { /* ignore */ }
    };
    document.addEventListener("input", onInput, true); document.addEventListener("change", onInput, true); document.addEventListener("submit", onSubmit, true);
    return () => { gone = true; strips.forEach((x) => x.remove()); clearTimeout(t0); clearTimeout(timer); clearInterval(every); document.removeEventListener("input", onInput, true); document.removeEventListener("change", onInput, true); document.removeEventListener("submit", onSubmit, true); };
  }, [path, search]);

  const drop = () => { try { for (const o of offer) { localStorage.removeItem(o.key); forget(o.key); } localStorage.removeItem(PENDING); } catch { /* ignore */ } location.replace(location.pathname + location.search.replace(/[?&](error|ok)=[^&]*/g, "").replace(/^&/, "?")); };

  if (!offer.length) return null;
  const at = new Date(Math.max(...offer.map((o) => o.at)));
  return (
    <div className="mb-3 flex flex-wrap items-center gap-3 rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-4 py-2 text-sm text-[#7A4A00]" role="status">
      <span>{labels.found.replace("{time}", `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`)}</span>
      <button type="button" onClick={drop} className="rounded-lg border border-navy/40 bg-white px-3 py-1.5">{labels.drop}</button>
    </div>
  );
}
