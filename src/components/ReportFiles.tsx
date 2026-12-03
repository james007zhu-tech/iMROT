import { Card } from "./ui";
import { mediaKindOf } from "@/lib/media";

/**
 * 照片和视频 on a saved record (朱总 2026-12-03 "图片、视频要在每个表单上有自己的存在感"): photos as pictures, videos
 * playable where they stand, papers by name — and the count in the title. `via` is the address the files are read
 * through (the partner portal has its own); `bare` leaves the card off, for use inside another block.
 */
export function ReportFiles({ files, title, via, bare }: { files: { name?: string; url: string }[]; title: string; via?: string; bare?: boolean }) {
  const all = files.filter((x, i, a) => a.findIndex((y) => y.url === x.url) === i);
  if (!all.length) return null;
  const src = (u: string) => (via ? u.replace("/api/uploads", via) : u);
  const seen = all.filter((f) => mediaKindOf(f.url) !== "file"), papers = all.filter((f) => mediaKindOf(f.url) === "file");
  const body = (<>
    {seen.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
      {seen.map((f) => mediaKindOf(f.url) === "video"
        ? <video key={f.url} src={src(f.url)} controls preload="metadata" playsInline className="h-28 w-full rounded-lg border bg-black object-contain" />
        : <a key={f.url} href={src(f.url)} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border bg-white">{/* eslint-disable-next-line @next/next/no-img-element */}<img src={src(f.url)} alt={f.name ?? ""} loading="lazy" className="h-28 w-full object-cover" /></a>)}
    </div>}
    {papers.length > 0 && <ul className={`flex flex-wrap gap-2 text-xs ${seen.length ? "mt-2" : ""}`}>{papers.map((f) => <li key={f.url}><a href={src(f.url)} target="_blank" rel="noreferrer" className="block max-w-[16rem] truncate rounded-lg border bg-white px-2 py-1 text-blue hover:underline">{f.name ?? f.url.split("/").pop()}</a></li>)}</ul>}
  </>);
  return bare ? <div><p className="mb-1 text-xs font-semibold text-navy/70">{title} · {all.length}</p>{body}</div> : <Card title={`${title} · ${all.length}`}>{body}</Card>;
}
