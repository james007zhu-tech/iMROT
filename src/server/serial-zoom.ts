/**
 * 第二遍放大读序列号 (朱总 2026-12-03 "电机的序列号识别要更加积极准确"): when the first reading of a nameplate photo
 * returns no serial number, the model is asked where the plate is, the plate is cut from the original pixels and
 * enlarged with the contrast raised, and the model is asked for the serial number alone. Words, rules and the cutting:
 * src/lib/serial-zoom.ts. Two more calls, only for a plate that came back without a number. Never throws: no image
 * library, no key, a model error — the first reading simply stands.
 */
import { complete, json } from "@/server/ai";
import { LOCATE_ASK, LOCATE_SYSTEM, ZOOM_ASK, ZOOM_SYSTEM, cutViews, parseBox, parseZoom } from "@/lib/serial-zoom";

const img = (b: Buffer) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
export async function zoomSerial(image: { mediaType: string; bytes: Buffer }): Promise<{ serial: string; certain: boolean; label?: string; doubt?: string } | null> {
  if (!process.env.ANTHROPIC_API_KEY || process.env.SERIAL_ZOOM === "off" || !/^image\/(jpeg|png|webp)$/.test(image.mediaType)) return null;
  try {
    const sharp = (await import("sharp")).default;
    const upright = await sharp(image.bytes).rotate().toBuffer();
    const meta = await sharp(upright).metadata(), w = meta.width ?? 0, h = meta.height ?? 0;
    if (w < 200 || h < 200) return null;
    const whole = await sharp(upright).resize({ width: 1500, height: 1500, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
    const box = await complete(LOCATE_SYSTEM, [{ role: "user", content: [img(whole), { type: "text", text: LOCATE_ASK }] }], 300).then((t) => parseBox(json(t))).catch(() => null);
    const views = await cutViews(sharp, upright, w, h, box);
    return parseZoom(json(await complete(ZOOM_SYSTEM, [{ role: "user", content: [img(whole), ...views.map(img), { type: "text", text: ZOOM_ASK }] }], 1200)));
  } catch (e) { console.warn(`[serial-zoom] second look failed: ${(e as Error).message.slice(0, 160)}`); return null; }
}
