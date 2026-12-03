/**
 * 第二遍放大读序列号 (朱总 2026-12-03): when the first reading of a nameplate photo returns no serial number, the photo
 * is cut into enlargements, the contrast is raised, and the model is asked for the serial number alone. Words and
 * rules: src/lib/serial-zoom.ts. Costs one more call, only for a plate that came back without a number. Never throws:
 * no image library, no key, a model error — the first reading simply stands.
 */
import { complete, json } from "@/server/ai";
import { ZOOM_ASK, ZOOM_SYSTEM, parseZoom, zoomBoxes } from "@/lib/serial-zoom";

const SIDE = 1500;
export async function zoomViews(bytes: Buffer): Promise<Buffer[]> {
  const sharp = (await import("sharp")).default;
  const upright = await sharp(bytes).rotate().toBuffer();
  const meta = await sharp(upright).metadata();
  const w = meta.width ?? 0, h = meta.height ?? 0;
  if (w < 200 || h < 200) return [];
  const clear = (b: Buffer | ReturnType<typeof sharp>) => (Buffer.isBuffer(b) ? sharp(b) : b).resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: false }).normalise().sharpen().jpeg({ quality: 88 }).toBuffer();
  const whole = await sharp(upright).resize({ width: SIDE, height: SIDE, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
  const cuts = await Promise.all(zoomBoxes(w, h).map((box) => clear(sharp(upright).extract(box))));
  return [whole, ...cuts];
}
export async function zoomSerial(image: { mediaType: string; bytes: Buffer }): Promise<{ serial: string; certain: boolean; label?: string; doubt?: string } | null> {
  if (!process.env.ANTHROPIC_API_KEY || process.env.SERIAL_ZOOM === "off" || !/^image\/(jpeg|png|webp)$/.test(image.mediaType)) return null;
  try {
    const views = await zoomViews(image.bytes);
    if (!views.length) return null;
    const content = [...views.map((b) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } })), { type: "text", text: ZOOM_ASK }];
    return parseZoom(json(await complete(ZOOM_SYSTEM, [{ role: "user", content }], 1200)));
  } catch (e) { console.warn(`[serial-zoom] second look failed: ${(e as Error).message.slice(0, 160)}`); return null; }
}
