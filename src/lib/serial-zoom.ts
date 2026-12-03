/**
 * 第二遍放大读序列号 (朱总 2026-12-03 "电机的序列号识别要更加积极准确"). The words of the second look at a nameplate,
 * kept apart from the code that cuts the picture so the test set can read them with the real model.
 *
 * Why a second look: the model sees a photo scaled down to about 1,500 px. A plate that fills a quarter of the picture
 * leaves a stamped serial number a few pixels high — the first reading returns the plate's printed data and no number.
 * The second look gets the same photo cut into enlargements with the contrast raised, and one job only.
 */
export const ZOOM_SYSTEM = `You are reading ONE equipment nameplate for an industrial service company. You get the same photo several times: first whole, then enlarged cut-outs of it (overlapping quarters and the middle), with the contrast raised. Your only job is the maker's SERIAL NUMBER of this one unit.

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
/** The cut-outs of a w × h picture: four overlapping quarters (60 % each way) and the middle. */
export function zoomBoxes(w: number, h: number): { left: number; top: number; width: number; height: number }[] {
  const cw = Math.round(w * 0.6), ch = Math.round(h * 0.6);
  return [[0, 0], [w - cw, 0], [0, h - ch], [w - cw, h - ch], [Math.round((w - cw) / 2), Math.round((h - ch) / 2)]].map(([left, top]) => ({ left, top, width: cw, height: ch }));
}
