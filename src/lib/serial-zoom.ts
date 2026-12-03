/**
 * 第二遍放大读序列号 (朱总 2026-12-03 "电机的序列号识别要更加积极准确"). The words of the second look at a nameplate,
 * kept apart from the code that cuts the picture so the test set can read them with the real model.
 *
 * Why a second look: the model sees a photo scaled down to about 1,500 px. A plate that fills a quarter of the picture
 * leaves a stamped serial number a few pixels high — the first reading returns the plate's printed data and no number.
 * The second look gets the same photo cut into enlargements with the contrast raised, and one job only.
 */
export const ZOOM_SYSTEM = `You are reading ONE equipment nameplate for an industrial service company. You get the same plate several times: first the whole photo, then enlargements cut from it — the plate itself, the plate with the contrast raised, and parts of it larger still (or, when the plate could not be located, overlapping quarters of the photo). Your only job is the maker's SERIAL NUMBER of this one unit.

Where it is: in a box or after a label such as S/N, SN, Ser. No., Serial No., No., Nr., Fabr.-Nr., Masch.-Nr., Motor No., Mfg No., 出厂编号, 产品编号, 制造编号, 机号, 编号, หมายเลขเครื่อง. It is often STAMPED, ENGRAVED or HANDWRITTEN into a blank box of an otherwise printed plate, so it looks different from the printed text — fainter, uneven, shiny. Look at every cut-out before you answer; the number may be legible in one cut-out only.

What it is NOT: the model / type designation, a standard (IEC 60034, GB/T …), a date or year alone, a rating (kW, HP, V, A, Hz, r/min, cos φ, IP, kg, °C, Ins. class), a bearing number, a part / article / catalogue number, a phone number.

Be forthcoming: when you can see a serial number but one or more characters are doubtful, still give your best reading character for character and set "certain" to false and name the doubtful characters in "doubt". Only answer found=false when the plate shows no serial number at all, or the box is empty or unreadable in every cut-out. Never invent digits.

Return only JSON: {"found": boolean, "serialNumber": string, "label": string (the words on the plate next to it, "" if none), "certain": boolean, "doubt": string}`;
export const ZOOM_ASK = "Find the serial number on this nameplate.";
export interface ZoomAnswer { found: boolean; serialNumber: string; label: string; certain: boolean; doubt: string }
/** What the model said, made safe: a serial number is 3–40 characters with at least one digit; anything else is no answer. */
export function parseZoom(raw: unknown): { serial: string; certain: boolean; label?: string; doubt?: string } | null {
  const r = (raw ?? {}) as Partial<ZoomAnswer>;
  const serial = String(r.serialNumber ?? "").replace(/\s+/g, " ").trim().replace(/^(s\/?n|ser(ial)?\.?\s*no\.?|no\.?|nr\.?)\s*[:：.]?\s*/i, "");
  if (!r.found || serial.length < 3 || serial.length > 40 || !/\d/.test(serial) || /^DCiT-/i.test(serial)) return null;
  return { serial, certain: r.certain === true, label: String(r.label ?? "").trim().slice(0, 40) || undefined, doubt: String(r.doubt ?? "").trim().slice(0, 120) || undefined };
}
/**
 * Before reading: where is the plate? The model is shown the whole photo and asked for the plate's place, so the
 * enlargement is cut from the ORIGINAL pixels of exactly that part — a plate that is a tenth of the picture is then
 * read at ten times the size the first reading saw it.
 */
export const LOCATE_SYSTEM = `You are shown one photo of industrial equipment. Find the equipment NAMEPLATE (rating plate, type plate, label with the maker's data). Answer with its place in the picture as fractions of the picture's width and height, origin at the top-left corner. Give a box that surely contains the whole plate — rather a little too large than too small. If there are several plates, take the one that carries the ratings (kW, V, A) or a serial number. Return only JSON: {"plate": boolean, "box": [x0, y0, x1, y1]}`;
export const LOCATE_ASK = "Where is the nameplate?";
export type Box = { x0: number; y0: number; x1: number; y1: number };
export function parseBox(raw: unknown): Box | null {
  const r = (raw ?? {}) as { plate?: boolean; box?: unknown };
  const b = Array.isArray(r.box) ? r.box.map(Number) : [];
  if (!r.plate || b.length !== 4 || b.some((v) => !Number.isFinite(v))) return null;
  const [x0, y0, x1, y1] = [Math.min(b[0], b[2]), Math.min(b[1], b[3]), Math.max(b[0], b[2]), Math.max(b[1], b[3])].map((v) => Math.min(1, Math.max(0, v)));
  return x1 - x0 < 0.02 || y1 - y0 < 0.02 ? null : { x0, y0, x1, y1 };
}
type Rect = { left: number; top: number; width: number; height: number };
/** The plate's box in pixels, with a margin of a fifth of its size on every side (the model's box is never exact), kept inside the picture. */
export function plateRect(w: number, h: number, b: Box, margin = 0.2): Rect {
  const mx = (b.x1 - b.x0) * margin, my = (b.y1 - b.y0) * margin;
  const left = Math.max(0, Math.floor((b.x0 - mx) * w)), top = Math.max(0, Math.floor((b.y0 - my) * h));
  const right = Math.min(w, Math.ceil((b.x1 + mx) * w)), bottom = Math.min(h, Math.ceil((b.y1 + my) * h));
  return { left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) };
}
/** The cut-outs of a w × h picture when the plate was not found: four overlapping quarters (60 % each way) and the middle. */
export function zoomBoxes(w: number, h: number): Rect[] {
  const cw = Math.round(w * 0.6), ch = Math.round(h * 0.6);
  return [[0, 0], [w - cw, 0], [0, h - ch], [w - cw, h - ch], [Math.round((w - cw) / 2), Math.round((h - ch) / 2)]].map(([left, top]) => ({ left, top, width: cw, height: ch }));
}
/**
 * The pictures the second look is shown. `sharp` is handed in (the app's image library; the test set brings its own),
 * `upright` is the photo already turned the right way up. With the plate's box: the plate itself enlarged — as it is,
 * with the contrast raised, and its upper and lower part larger still. Without: the quarters and the middle.
 */
const SIDE = 1500;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function cutViews(sharp: (input: Buffer) => any, upright: Buffer, w: number, h: number, box: Box | null): Promise<Buffer[]> {
  const fit = { width: SIDE, height: SIDE, fit: "inside" as const };
  const clear = (r: Rect): Promise<Buffer> => sharp(upright).extract(r).resize({ ...fit, withoutEnlargement: false }).normalise().sharpen().jpeg({ quality: 88 }).toBuffer();
  if (!box) return Promise.all(zoomBoxes(w, h).map(clear));
  const p = plateRect(w, h, box), half = Math.round(p.height * 0.6);
  const plain: Promise<Buffer> = sharp(upright).extract(p).resize({ ...fit, withoutEnlargement: false }).jpeg({ quality: 90 }).toBuffer();
  return Promise.all([plain, clear(p), clear({ ...p, height: half }), clear({ ...p, top: p.top + p.height - half, height: half })]);
}
