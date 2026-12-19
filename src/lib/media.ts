/** A file kept with a record: a photo, a video, or a paper. `own` marks a file that belongs to ONE machine of a multi-machine document. */
export type Att = { name: string; url: string; kind?: string; own?: boolean; /** who filed it and when (papers that are kept for good — the customer's inquiry files) */ by?: string; at?: string };
export type MediaKind = "image" | "video" | "file";
const ext = (u: string) => (/\.([a-z0-9]{1,6})(?:\?.*)?$/i.exec(u)?.[1] ?? "").toLowerCase();
export const mediaKindOf = (u: string): MediaKind => { const e = ext(u); return ["mp4", "mov", "m4v"].includes(e) ? "video" : ["jpg", "jpeg", "png", "webp", "gif", "heic"].includes(e) ? "image" : "file"; };
/** Posted by a MediaBox: the files added on this visit (JSON in a hidden field). Only our own stored files are accepted. */
export function mediaOf(v: FormDataEntryValue | null | undefined, kind?: string): Att[] {
  try {
    const list = JSON.parse(String(v || "[]")) as Att[];
    return (Array.isArray(list) ? list : []).filter((a) => a && typeof a.url === "string" && /^\/api\/uploads\/[A-Za-z0-9._-]+$/.test(a.url)).slice(0, 40)
      .map((a) => ({ name: String(a.name ?? "").slice(0, 160) || a.url.split("/").pop()!, url: a.url, kind: kind ?? (mediaKindOf(a.url) === "video" ? "VIDEO" : mediaKindOf(a.url) === "image" ? "PHOTO" : "FILE") }));
  } catch { return []; }
}
/** Photos and videos first, papers after; one entry per file. */
export function uniqueMedia<T extends { url: string }>(files: T[]): T[] { return files.filter((x, i, a) => a.findIndex((y) => y.url === x.url) === i); }
