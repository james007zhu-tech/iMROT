/**
 * 一个入口 — the reading, measured (方案 "两个前提": a test key and a fixed set of papers with their right answers).
 * Sends every case of scripts/dev/fixtures/intake/cases.json to the model exactly as the app does (src/lib/intake.ts),
 * compares the reading with the expected answer field by field, and writes the readings to OUT for the record.
 * A change to the prompt or the model is released only when this does not score lower than before.
 *
 *   KEY_FILE=.dev-ops/ai-key.txt node scripts/dev/intake-read.mjs [--only id] [--model name] [--out dir]
 *
 * Needs Node ≥ 22.18 (runs the TypeScript source directly) and nothing else. The key is read from KEY_FILE (or
 * ANTHROPIC_API_KEY) and is never printed. The papers are invented (make-intake-fixtures.cjs) — no customer data leaves.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readingRequest, parseReading, toolInput, arithmetic, disagreements, notInText, taxIdCheck } from "../../src/lib/intake.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const DIR = path.join(here, "fixtures", "intake");
const OUT = arg("out", path.join(here, "fixtures", "intake-out"));
const MODEL = arg("model", process.env.ANTHROPIC_MODEL || "claude-opus-5-6");
const only = arg("only");
// how the model is asked — the same as src/lib/model-request.ts: adaptive thinking + effort, room for the thinking on top.
// --effort none sends neither (to compare with a model that was asked without them, e.g. --model claude-sonnet-5-5 --effort none)
const EFFORT = arg("effort", process.env.ANTHROPIC_EFFORT || "high");
const asked = (body) => (EFFORT === "none" ? body : { ...body, thinking: { type: "adaptive" }, output_config: { effort: EFFORT }, max_tokens: body.max_tokens + 16000 });
const key = process.env.ANTHROPIC_API_KEY || fs.readFileSync(process.env.KEY_FILE, "utf8").trim();
const TYPES = { ".pdf": "application/pdf", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".txt": "text/plain" };
const US = { name: "DUCHENG INDUSTRIAL (THAILAND) CO., LTD." };
const squash = (s) => String(s ?? "").toUpperCase().replace(/[^A-Z0-9฀-๿]/g, "");
const get = (o, p) => p.split(".").reduce((x, k) => (x == null ? x : x[k]), o);

async function read(files, text) {
  const t0 = Date.now();
  const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ ...asked(readingRequest(files, text, US)), model: MODEL }), signal: AbortSignal.timeout(180000) });
  if (!res.ok) throw new Error(`API ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const j = await res.json();
  return { result: parseReading(toolInput(j), files.length), ms: Date.now() - t0, usage: j.usage };
}

/** One expected document against one reading: the fields that differ. */
function compare(exp, got) {
  const miss = [];
  let n = 0;
  for (const [k, want] of Object.entries(exp)) {
    if (k === "lines" || k === "machines") {
      n++; if ((got[k] ?? []).length !== want.length) { miss.push(`${k}: ${got[k]?.length} read, ${want.length} printed`); continue; }
      want.forEach((w, i) => { for (const [f, v] of Object.entries(w)) { n++; const g = got[k][i][f]; const ok = typeof v === "number" ? Math.abs((g ?? NaN) - v) < 0.005 : squash(g) === squash(v); if (!ok) miss.push(`${k}.${i}.${f}: read ${JSON.stringify(g)}, printed ${JSON.stringify(v)}`); } });
      continue;
    }
    n++;
    if (k === "fileCount") { if (got.files.length !== want) miss.push(`files: ${got.files.length}, expected ${want}`); continue; }
    if (k === "refs") { for (const r of want) if (!(got.refs ?? []).some((x) => squash(x) === squash(r)) && squash(got.docNo) !== squash(r)) miss.push(`refs: ${r} not read (${JSON.stringify(got.refs)})`); continue; }
    const g = get(got, k);
    const ok = typeof want === "number" ? Math.abs((g ?? NaN) - want) < 0.005 : typeof want === "boolean" ? g === want : k.endsWith("signedBy") || k.endsWith("contactName") || k.endsWith("issuer.name") ? squash(g).includes(squash(want).replace(/^(MR|MS|MRS|KHUN)/, "")) : squash(g) === squash(want);
    if (!ok) miss.push(`${k}: read ${JSON.stringify(g)}, expected ${JSON.stringify(want)}`);
  }
  return { n, miss };
}

const cases = JSON.parse(fs.readFileSync(path.join(DIR, "cases.json"), "utf8")).filter((c) => !only || c.id === only);
fs.mkdirSync(OUT, { recursive: true });
let fields = 0, wrong = 0, failed = 0, ms = 0, tokIn = 0, tokOut = 0;
console.log(`model ${MODEL} · ${cases.length} case(s)\n`);
for (const c of cases) {
  const files = c.files.map((f) => ({ name: f, mediaType: TYPES[path.extname(f)] ?? "application/octet-stream", base64: fs.readFileSync(path.join(DIR, f)).toString("base64") }));
  const scan = c.files.some((f) => !/\.(pdf|txt)$/.test(f));
  try {
    const [a, b] = await Promise.all([read(files, c.text), scan ? read(files, c.text) : null]);
    ms += a.ms; tokIn += a.usage.input_tokens + (b?.usage.input_tokens ?? 0); tokOut += a.usage.output_tokens + (b?.usage.output_tokens ?? 0);
    fs.writeFileSync(path.join(OUT, `${c.id}.json`), JSON.stringify({ model: MODEL, case: c.id, first: a.result, second: b?.result ?? null }, null, 1));
    const docs = a.result.documents, problems = [];
    let n = 1;
    if (!!c.expectOther !== a.result.otherRequest) problems.push(`otherRequest: ${a.result.otherRequest}, expected ${!!c.expectOther}`);
    if (!c.expectOther) {
      n++; if (docs.length !== c.expect.length) problems.push(`documents: ${docs.length} read, ${c.expect.length} expected (${docs.map((d) => d.kind).join(", ")})`);
      // several papers of one kind (a batch of nameplates): each is the reading of its own file, in whatever order the model lists them
      c.expect.forEach((e, i) => { const d = (c.expect.filter((p) => p.kind === e.kind).length > 1 ? docs.find((x) => x.kind === e.kind && x.files?.[0] === i) : docs.find((x) => x.kind === e.kind && !c.expect.slice(0, i).some((p) => p.kind === e.kind))) ?? docs[i]; if (!d) { problems.push(`document ${i + 1} (${e.kind}) not read`); return; } const r = compare(e, d); n += r.n; problems.push(...r.miss); });
    }
    fields += n; wrong += problems.length; if (problems.length) failed++;
    // what the system's own checks say about the reading (not scored: shown so a person sees them work)
    const own = docs.flatMap((d, i) => { const other = b?.result.documents[i]; return [...arithmetic(d).filter((x) => x.level !== "ok").map((x) => `${x.level} ${x.code}`), ...(taxIdCheck(d.issuer, true)?.level === "fail" ? ["fail TAX_ID_BAD"] : []), ...(scan && b ? disagreements(d, other).map((p) => `two readings differ: ${p}`) : []), ...d.lowConfidence.map((p) => `model unsure: ${p}`)]; });
    console.log(`${problems.length ? "MISS" : "ok  "} ${c.id.padEnd(22)} ${String(a.ms).padStart(6)} ms  ${docs.map((d) => `${d.kind} ${d.confidence}`).join(" + ") || (a.result.otherRequest ? "(other request)" : "—")}`);
    for (const p of problems) console.log(`       ✕ ${p}`);
    for (const p of own) console.log(`       · ${p}`);
  } catch (e) { failed++; wrong++; fields++; console.log(`FAIL ${c.id.padEnd(22)} ${String(e.message).slice(0, 200)}`); }
}
const score = fields ? Math.round(((fields - wrong) / fields) * 1000) / 10 : 0;
console.log(`\n${cases.length - failed}/${cases.length} cases fully right · ${fields - wrong}/${fields} fields right (${score}%) · ${Math.round(ms / Math.max(1, cases.length))} ms per reading · tokens in ${tokIn} out ${tokOut}`);
fs.writeFileSync(path.join(OUT, "score.json"), JSON.stringify({ model: MODEL, effort: EFFORT, tokensIn: tokIn, tokensOut: tokOut, msPerReading: Math.round(ms / Math.max(1, cases.length)), at: new Date().toISOString(), cases: cases.length, casesRight: cases.length - failed, fields, fieldsRight: fields - wrong, score }, null, 1));
process.exit(failed ? 1 : 0);
