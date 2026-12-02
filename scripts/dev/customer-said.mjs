/**
 * The customer in the person's words, matched by the model (src/server/equipment-intake.ts, customerSaid) — a check with
 * invented companies only, the same prompt as the app. KEY_FILE=.dev-ops/ai-key.txt node scripts/dev/customer-said.mjs
 */
import fs from "node:fs";
const key = fs.readFileSync(process.env.KEY_FILE ?? ".dev-ops/ai-key.txt", "utf8").trim();
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const src = fs.readFileSync(new URL("../../src/server/equipment-intake.ts", import.meta.url), "utf8");
const SYSTEM = /"(You match the customer named[^"]+)"/.exec(src)[1];
const LIST = [["CTH0000001", "GREATWALL RUBBER (THAILAND) CO., LTD.", ""], ["CTH0000002", "SIAM ORCHID TYRE CO., LTD.", "บริษัท สยามออร์คิดไทร์ จำกัด"], ["CTH0000003", "DINGSHENG NEW MATERIALS COMPANY LIMITED", ""], ["CTH0000004", "THAI DING SHENG TYRE CO., LTD.", ""], ["CTH0000005", "BLUE RIVER AUTO PARTS (THAILAND) CO., LTD.", ""], ["CTH0000006", "EASTERN SEABOARD PACKAGING CO., LTD.", "บริษัท อีสเทิร์นซีบอร์ด แพ็คเกจจิ้ง จำกัด"]];
const CASES = [["长城橡胶的一台电机。推进维修。", "CTH0000001"], ["这台电机推进维修", "NONE"], ["蓝河汽配送来两台变频器，要修", "CTH0000005"], ["มอเตอร์ของ สยามออร์คิดไทร์ ส่งซ่อม", "CTH0000002"], ["鼎盛的变频器，推进维修", "NONE"], ["东部沿海包装的电机", "CTH0000006"]];
let bad = 0;
for (const [text, want] of CASES) {
  const res = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: MODEL, max_tokens: 600, system: SYSTEM, messages: [{ role: "user", content: `Message:\n${text}\n\nCustomers (code, name, local name):\n${LIST.map((c) => c.join("\t")).join("\n")}` }] }) });
  const j = await res.json(); const got = ((j.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("") || JSON.stringify(j).slice(0, 200)).trim().split(/\s/).pop().replace(/[^A-Za-z0-9-]/g, "").toUpperCase();
  if (got !== want) bad++;
  console.log(`${got === want ? "ok  " : "DIFF"} ${text} → ${got}${got === want ? "" : ` (expected ${want})`}`);
}
console.log(bad ? `${bad} of ${CASES.length} differ` : `all ${CASES.length} as expected · ${MODEL}`);
