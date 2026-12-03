/**
 * 第二遍放大读序列号, measured (朱总 2026-12-03 "电机的序列号识别要更加积极准确"). For every hard nameplate of
 * fixtures/serial/cases.json: the ordinary reading first (exactly as the app sends it), then the second look — the
 * plate located, cut out and enlarged by the app's own code (src/lib/serial-zoom.ts) — and what each returned against
 * the number printed. Needs the image library: SHARP_DIR=<a folder with node_modules/sharp> when it is not installed here.
 * A change to either prompt is released only when the last column does not get worse.
 *
 *   KEY_FILE=.dev-ops/ai-key.txt node scripts/dev/serial-zoom-read.mjs [--only id] [--model name]
 *
 * The plates are invented (make-hard-plates.cjs). The key is read from KEY_FILE (or ANTHROPIC_API_KEY), never printed.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readingRequest, parseReading, toolInput } from "../../src/lib/intake.ts";
import { createRequire } from "node:module";
import { LOCATE_ASK, LOCATE_SYSTEM, ZOOM_ASK, ZOOM_SYSTEM, cutViews, parseBox, parseZoom } from "../../src/lib/serial-zoom.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.join(here, "fixtures", "serial");
const MODEL = arg("model", process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5");
const only = arg("only");
const key = process.env.ANTHROPIC_API_KEY || fs.readFileSync(process.env.KEY_FILE, "utf8").trim();
const sharp = createRequire(process.env.SHARP_DIR ? path.join(process.env.SHARP_DIR, "x.js") : import.meta.url)("sharp");
const img = (b) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: b.toString("base64") } });
const said = (out) => { const t = (out.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join(""); try { return JSON.parse(t.match(/\{[\s\S]*\}/)?.[0] ?? "null"); } catch { return null; } };
const squash = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
async function call(body) {
  const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: MODEL, ...body }) });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json();
}
const cases = JSON.parse(fs.readFileSync(path.join(DIR, "cases.json"), "utf8")).filter((c) => !only || c.id === only);
console.log(`model ${MODEL} · ${cases.length} plate(s)\n`);
let right = 0, firstRight = 0;
for (const c of cases) {
  const file = { name: c.file, mediaType: "image/jpeg", base64: fs.readFileSync(path.join(DIR, c.file)).toString("base64") };
  const first = parseReading(toolInput(await call(readingRequest([file], undefined, { name: "DUCHENG INDUSTRIAL (THAILAND) CO., LTD." }))), 1);
  const plate = first.documents.find((d) => d.kind === "NAMEPLATE");
  const s1 = plate?.nameplate?.serialNumber ?? "";
  // the second look, as src/server/serial-zoom.ts does it: locate the plate, cut it from the original, read the number
  const upright = await sharp(fs.readFileSync(path.join(DIR, c.file))).rotate().toBuffer();
  const meta = await sharp(upright).metadata();
  const whole = await sharp(upright).resize({ width: 1500, height: 1500, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 86 }).toBuffer();
  const box = parseBox(said(await call({ max_tokens: 300, system: LOCATE_SYSTEM, messages: [{ role: "user", content: [img(whole), { type: "text", text: LOCATE_ASK }] }] })));
  const views = await cutViews(sharp, upright, meta.width, meta.height, box);
  const z = parseZoom(said(await call({ max_tokens: 1200, system: ZOOM_SYSTEM, messages: [{ role: "user", content: [img(whole), ...views.map(img), { type: "text", text: ZOOM_ASK }] }] })));
  if (process.env.KEEP_VIEWS) views.forEach((v, i) => fs.writeFileSync(path.join(process.env.KEEP_VIEWS, `${c.id}-${i}.jpg`), v));
  const ok1 = squash(s1) === squash(c.serial), ok2 = squash(z?.serial) === squash(c.serial);
  // what the app ends with: the first reading's number when it has one, else the second look's
  const final = s1 ? ok1 : ok2;
  if (ok1) firstRight++; if (final) right++;
  console.log(`${final ? "ok  " : "FAIL"} ${c.id.padEnd(18)} printed ${c.serial.padEnd(12)} · first reading ${(s1 || "—").padEnd(12)} ${ok1 ? "✓" : s1 ? "✗" : " "} · second look ${(z?.serial ?? "—").padEnd(12)} ${ok2 ? "✓" : z ? "✗" : " "}${z ? (z.certain ? " certain" : ` in doubt${z.doubt ? ` (${z.doubt})` : ""}`) : ""}${plate?.lowConfidence?.includes("nameplate.serialNumber") ? " · first reading flagged its number" : ""} · plate ${box ? `found (${Math.round((box.x1 - box.x0) * 100)}% of the width)` : "not located"}`);
}
console.log(`\n${right}/${cases.length} right in the end · first reading alone ${firstRight}/${cases.length}`);
process.exit(right === cases.length ? 0 : 1);
