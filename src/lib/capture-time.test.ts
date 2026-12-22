import { describe, expect, it } from "vitest";
import { captureTime } from "./capture-time";

/** A minimal JPEG whose EXIF says when it was taken (and, to prove it is ignored, nothing about where). */
function jpeg(when: string | null, offset?: string): Buffer {
  const str = (s: string) => Buffer.from(`${s}\0`, "latin1");
  const entries: { tag: number; data: Buffer }[] = [];
  if (when) entries.push({ tag: 0x9003, data: str(when) });
  if (offset) entries.push({ tag: 0x9011, data: str(offset) });
  // TIFF: header(8) + IFD0 (1 entry → Exif IFD) + Exif IFD + data
  const ifd0At = 8, exifAt = ifd0At + 2 + 12 + 4, dataAt = exifAt + 2 + entries.length * 12 + 4;
  const tiff = Buffer.alloc(dataAt + entries.reduce((n, e) => n + e.data.length, 0));
  tiff.write("MM", 0, "latin1"); tiff.writeUInt16BE(42, 2); tiff.writeUInt32BE(ifd0At, 4);
  tiff.writeUInt16BE(1, ifd0At); tiff.writeUInt16BE(0x8769, ifd0At + 2); tiff.writeUInt16BE(4, ifd0At + 4); tiff.writeUInt32BE(1, ifd0At + 6); tiff.writeUInt32BE(exifAt, ifd0At + 10);
  tiff.writeUInt16BE(entries.length, exifAt);
  let at = dataAt;
  entries.forEach((e, i) => { const p = exifAt + 2 + i * 12; tiff.writeUInt16BE(e.tag, p); tiff.writeUInt16BE(2, p + 2); tiff.writeUInt32BE(e.data.length, p + 4); tiff.writeUInt32BE(at, p + 8); e.data.copy(tiff, at); at += e.data.length; });
  const app1 = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const head = Buffer.alloc(4); head[0] = 0xff; head[1] = 0xe1; head.writeUInt16BE(app1.length + 2, 2);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), head, app1, Buffer.from([0xff, 0xd9])]);
}
/** A minimal MP4: ftyp + moov/mvhd with the creation time (seconds since 1904). */
export function mp4(when: Date | null): Buffer {
  const ftyp = Buffer.concat([Buffer.from([0, 0, 0, 16]), Buffer.from("ftypisom", "latin1"), Buffer.from([0, 0, 2, 0])]);
  const mvhd = Buffer.alloc(32); mvhd.writeUInt32BE(32, 0); mvhd.write("mvhd", 4, "latin1"); mvhd.writeUInt32BE(when ? Math.floor(when.getTime() / 1000) + 2082844800 : 0, 12);
  const moov = Buffer.alloc(8); moov.writeUInt32BE(8 + mvhd.length, 0); moov.write("moov", 4, "latin1");
  return Buffer.concat([ftyp, moov, mvhd]);
}

describe("capture time read from the file", () => {
  it("a photo's EXIF DateTimeOriginal; Thailand's time when the file gives no offset", () => {
    expect(captureTime(jpeg("2026:12:22 14:03:55"), "a.jpg")?.toISOString()).toBe("2026-12-22T07:03:55.000Z");
    expect(captureTime(jpeg("2026:12:22 14:03:55", "+08:00"), "a.jpg")?.toISOString()).toBe("2026-12-22T06:03:55.000Z");
  });
  it("a photo without it (forwarded through a chat app) has no time", () => {
    expect(captureTime(jpeg(null), "a.jpg")).toBeNull();
    expect(captureTime(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), "a.jpg")).toBeNull();
    expect(captureTime(Buffer.from("not a picture"), "a.png")).toBeNull();
  });
  it("a video's creation time; zero means the file does not say", () => {
    expect(captureTime(mp4(new Date("2026-12-22T03:00:00Z")), "run.mp4")?.toISOString()).toBe("2026-12-22T03:00:00.000Z");
    expect(captureTime(mp4(null), "run.mp4")).toBeNull();
    expect(captureTime(mp4(new Date("2026-12-22T03:00:00Z")), "run.MOV")?.toISOString()).toBe("2026-12-22T03:00:00.000Z");
  });
});
