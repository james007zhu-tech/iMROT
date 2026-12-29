import { Card, Tag, inputCls, btnPrimary } from "./ui";
import { MediaBox } from "./MediaBox";
import { mediaKindOf } from "@/lib/media";

/**
 * 每样文件有自己的位置 (朱总 2026-12-03: 客户 "必须得有一个地方放着这三份文件" — DBD、ภ.พ.20、银行存折首页；设备
 * "必须包括三个主题的图片" — 铭牌、整体、所在位置). A record's papers or photos by named place: every place shows what
 * it holds or says in words that it is still empty; more can be added to any place; a file that stands in the wrong
 * place is moved to the right one. Nothing is removed here (表单允许修改，不允许删除).
 */
export type SlotFile = { name?: string; url: string; kind?: string };
export function FileSlots({ title, slots, other, files, add, move, labels, prefix, auto }: {
  title: string; slots: { kind: string; label: string; hint?: string }[]; /** the place for everything else */ other: { kind: string; label: string };
  files: SlotFile[]; /** absent = the viewer may look, not add */ add?: (f: FormData) => Promise<void>; move?: (f: FormData) => Promise<void>;
  labels: { missing: string; addTo: string; save: string; moveTo: string; move: string; pick: string }; prefix: string;
  /** 自动归类 (朱总 2026-12-29): given, nobody chooses a place before uploading — the action is sent kind AUTO and sorts the files itself; these are the words said instead of the choice */ auto?: string;
}) {
  const known = new Set(slots.map((s) => s.kind));
  const of = (kind: string) => files.filter((f) => (known.has(f.kind ?? "") ? f.kind === kind : kind === other.kind));
  const all = [...slots, other];
  const tile = (f: SlotFile, here: string) => (
    <div key={f.url} className="overflow-hidden rounded-lg border bg-white">
      {mediaKindOf(f.url) === "image"
        ? <a href={f.url} target="_blank" rel="noreferrer">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={f.url} alt={f.name ?? ""} loading="lazy" className="h-32 w-full object-cover" /></a>
        : mediaKindOf(f.url) === "video" ? <video src={f.url} controls preload="metadata" playsInline className="h-32 w-full bg-black object-contain" />
        : <a href={f.url} target="_blank" rel="noreferrer" className="flex h-16 items-center gap-2 px-3 text-sm text-blue hover:underline"><span className="rounded border border-navy/40 px-1.5 text-[11px] font-bold text-navy">{(f.url.split(".").pop() ?? "").toUpperCase()}</span><span className="truncate">{f.name ?? f.url.split("/").pop()}</span></a>}
      {move && <form action={move} data-nodraft className="flex items-center gap-1 border-t px-2 py-1 text-xs">
        <input type="hidden" name="url" value={f.url} />
        <select name="kind" defaultValue={here} aria-label={labels.moveTo} className="min-w-0 flex-1 rounded border border-navy/30 bg-white px-1 py-1">{all.map((s) => <option key={s.kind} value={s.kind}>{s.label}</option>)}</select>
        <button className="whitespace-nowrap rounded border border-navy/40 px-2 py-1 font-semibold">{labels.move}</button>
      </form>}
    </div>);
  return (
    <Card title={title}>
      <div className="grid gap-3 md:grid-cols-3">
        {slots.map((s) => { const mine = of(s.kind); return (
          <div key={s.kind} className={`rounded-xl border p-3 ${mine.length ? "border-hair bg-white" : "border-[#E6A23C] bg-[#FFF8EC]"}`} data-slot={s.kind}>
            <div className="mb-2 flex items-center gap-2"><span className="text-sm font-bold text-navy">{s.label}</span>{mine.length ? <Tag>✓ {mine.length}</Tag> : <span className="whitespace-nowrap rounded-full bg-[#E6A23C] px-2 py-0.5 text-xs font-bold text-white">{labels.missing}</span>}</div>
            {mine.length ? <div className="grid grid-cols-2 gap-2">{mine.map((f) => tile(f, s.kind))}</div> : <p className="text-xs text-[#7A4A00]">{s.hint ?? ""}</p>}
          </div>); })}
      </div>
      {of(other.kind).length > 0 && <div className="mt-3" data-slot={other.kind}><p className="mb-1 text-xs font-semibold text-navy/70">{other.label} · {of(other.kind).length}</p><div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">{of(other.kind).map((f) => tile(f, other.kind))}</div></div>}
      {add && <form action={add} data-nodraft className="mt-3 space-y-2 rounded-xl border border-dashed border-navy/35 p-3">
        {auto ? <><input type="hidden" name="kind" value="AUTO" /><p className="text-sm text-navy/80" data-auto-sort>{auto}</p></> : <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-navy">{labels.addTo}
          <select name="kind" required defaultValue={slots.find((s) => !of(s.kind).length)?.kind ?? ""} className={`${inputCls} w-auto min-w-[12rem]`}><option value="" disabled>{labels.pick}</option>{all.map((s) => <option key={s.kind} value={s.kind}>{s.label}</option>)}</select>
        </label>}
        <MediaBox name="files" prefix={prefix} required />
        <button className={btnPrimary}>{labels.save}</button>
      </form>}
    </Card>
  );
}
