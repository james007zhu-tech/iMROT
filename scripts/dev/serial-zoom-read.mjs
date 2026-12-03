/**
 * 第二遍放大读序列号, measured (朱总 2026-12-03 "电机的序列号识别要更加积极准确"). For every hard nameplate of
 * fixtures/serial/cases.json: the ordinary reading first (exactly as the app sends it), then the second look at the
 * enlargements (fixtures/serial/zoom, cut by the app's own code) — and what each returned against the number printed.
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
import { ZOOM_ASK, ZOOM_SYSTEM, parseZoom } from "../../src/lib/serial-zoom.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.join(here, "fixtures", "serial");
const MODEL = arg("model", process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5");
const only = arg("only");
const key = process.env.ANTHROPIC_API_KEY || fs.readFileSync(process.env.KEY_FILE, "utf8").trim();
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
  const views = fs.readdirSync(path.join(DIR, "zoom")).filter((f) => f.startsWith(`${c.id}-`)).sort();
  const content = [...views.map((f) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: fs.readFileSync(path.join(DIR, "zoom", f)).toString("base64") } })), { type: "text", text: ZOOM_ASK }];
  const out = await call({ max_tokens: 1200, system: ZOOM_SYSTEM, messages: [{ role: "user", content }] });
  const text = (out.content ?? []).filter((x) => x.type === "text").map((x) => x.text).join("");
  let z = null; try { z = parseZoom(JSON.parse(text.match(/\{[\s\S]*\}/)?.[0] ?? "null")); } catch { /* no answer */ }
  const ok1 = squash(s1) === squash(c.serial), ok2 = squash(z?.serial) === squash(c.serial);
  // what the app ends with: the first reading's number when it has one, else the second look's
  const final = s1 ? ok1 : ok2;
  if (ok1) firstRight++; if (final) right++;
  console.log(`${final ? "ok  " : "FAIL"} ${c.id.padEnd(18)} printed ${c.serial.padEnd(12)} · first reading ${(s1 || "—").padEnd(12)} ${ok1 ? "✓" : s1 ? "✗" : " "} · second look ${(z?.serial ?? "—").padEnd(12)} ${ok2 ? "✓" : z ? "✗" : " "}${z ? (z.certain ? " certain" : ` in doubt${z.doubt ? ` (${z.doubt})` : ""}`) : ""}${plate?.lowConfidence?.includes("nameplate.serialNumber") ? " · first reading flagged its number" : ""}`);
}
console.log(`\n${right}/${cases.length} right in the end · first reading alone ${firstRight}/${cases.length}`);
process.exit(right === cases.length ? 0 : 1);
