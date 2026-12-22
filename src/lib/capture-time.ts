/**
 * 拍摄时间 (朱总 2026-12-22: "时间戳以视频、照片拍摄时间信息读出来为准，地址信息不管") — when a photo or a video was
 * taken, read from the file itself: a photo's EXIF DateTimeOriginal (JPEG, and HEIC / PNG that carry an Exif block), a
 * video's creation time (MP4 / MOV `mvhd`). A file that was forwarded through a chat app has usually lost it — then
 * there is no time (null) and the caller asks for the original. Location tags are never read. Pure: bytes in, date out.
 */
const ascii = (b: Buffer, at: number, n: number) => b.subarray(at, at + n).toString("latin1");

/** "2026:12:22 14:03:55" (+ optional "+07:00") → Date. With no offset in the file the time is taken as Thailand's (the sites are there). */
function exifDate(text: string, offset?: string): Date | null {
  const m = /^(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(text);
  if (!m || m[1] === "0000") return null;
  const off = offset && /^[+-]\d{2}:\d{2}$/.test(offset) ? offset : "+07:00";
  const d = new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${off}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A TIFF block (what EXIF is): DateTimeOriginal (0x9003), else DateTimeDigitized (0x9004), from the Exif sub-directory. */
function fromTiff(b: Buffer, base: number): Date | null {
  if (base + 8 > b.length) return null;
  const le = ascii(b, base, 2) === "II";
  if (!le && ascii(b, base, 2) !== "MM") return null;
  const u16 = (at: number) => (at + 2 <= b.length ? (le ? b.readUInt16LE(at) : b.readUInt16BE(at)) : 0);
  const u32 = (at: number) => (at + 4 <= b.length ? (le ? b.readUInt32LE(at) : b.readUInt32BE(at)) : 0);
  if (u16(base + 2) !== 42) return null;
  const dir = (at: number) => { const out = new Map<number, { count: number; value: number; pos: number }>(); const n = u16(at); if (n > 500) return out; for (let i = 0; i < n; i++) { const e = at + 2 + i * 12; if (e + 12 > b.length) break; out.set(u16(e), { count: u32(e + 4), value: u32(e + 8), pos: e + 8 }); } return out; };
  const ifd0 = dir(base + u32(base + 4));
  const exifAt = ifd0.get(0x8769);
  if (!exifAt) return null;
  const exif = dir(base + exifAt.value);
  const text = (tag: number) => { const t = exif.get(tag); if (!t || t.count < 2 || t.count > 64) return undefined; const at = t.count <= 4 ? t.pos : base + t.value; return ascii(b, at, t.count).replace(/\0.*$/, ""); };
  for (const [tag, offTag] of [[0x9003, 0x9011], [0x9004, 0x9012]] as const) { const v = text(tag); const d = v ? exifDate(v, text(offTag)) : null; if (d) return d; }
  return null;
}

function photoTime(b: Buffer): Date | null {
  // JPEG: the APP1 segment that begins "Exif\0\0"
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
    let at = 2;
    while (at + 4 <= b.length && b[at] === 0xff) {
      const marker = b[at + 1], size = b.readUInt16BE(at + 2);
      if (marker === 0xe1 && ascii(b, at + 4, 6) === "Exif\0\0") return fromTiff(b, at + 10);
      if (marker === 0xda || size < 2) break;
      at += 2 + size;
    }
    return null;
  }
  // HEIC / PNG / WebP: the Exif block sits somewhere inside — find a TIFF header that reads as one
  for (let at = b.indexOf("Exif"); at >= 0 && at < b.length; at = b.indexOf("Exif", at + 4)) {
    for (let k = at + 4; k < Math.min(at + 16, b.length - 8); k++) if ((ascii(b, k, 4) === "II*\0" || ascii(b, k, 4) === "MM\0*")) { const d = fromTiff(b, k); if (d) return d; }
  }
  return null;
}

/** MP4 / MOV: the movie header's creation time, seconds since 1904-01-01 UTC. Zero (or absurd) = the file does not say. */
function videoTime(b: Buffer): Date | null {
  for (let at = b.indexOf("mvhd"); at >= 4 && at < b.length; at = b.indexOf("mvhd", at + 4)) {
    const version = b[at + 4];
    const secs = version === 1 ? (at + 16 <= b.length ? Number(b.readBigUInt64BE(at + 8)) : 0) : (at + 12 <= b.length ? b.readUInt32BE(at + 8) : 0);
    if (!secs) continue;
    const d = new Date((secs - 2082844800) * 1000);
    if (d.getUTCFullYear() >= 2005 && d.getTime() < Date.now() + 2 * 86400_000) return d;
  }
  return null;
}

/** When the photo or video was taken, or null when the file does not carry it. */
export function captureTime(bytes: Buffer, fileName: string): Date | null {
  try {
    const ext = (fileName.split(".").pop() ?? "").toLowerCase();
    if (["mp4", "mov", "m4v", "3gp", "qt"].includes(ext) || ascii(bytes, 4, 4) === "ftyp" && !/hei[cfx]|mif1|avif/.test(ascii(bytes, 8, 12))) return videoTime(bytes) ?? null;
    return photoTime(bytes);
  } catch { return null; }
}
