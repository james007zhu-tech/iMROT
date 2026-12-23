/**
 * 硅基员工录自己的签名 (朱总 2026-12-23): set_my_signature takes a PNG and nothing else, and only ever writes the caller's own.
 * Run: npx tsx scripts/dev/probe-agent-signature.ts   (local test database only)
 */
import { deflateSync } from "node:zlib";
import { prisma } from "../../src/lib/db";
import { callTool, toolList } from "../../src/server/agent-api";
import type { AgentWho } from "../../src/server/agent-keys";

let bad = 0;
const assert = (ok: boolean, what: string) => { console.log(`  ${ok ? "ok" : "FAIL"}  ${what}`); if (!ok) bad++; };
/** A clear PNG w × h with one dark stroke — made here, so no real signature ever sits in the repository. */
function png(w: number, h: number): Buffer {
  const crcT = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (t: string, d: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(t, "ascii"), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const raw = Buffer.alloc((w * 4 + 1) * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (Math.abs(y - h / 2 - Math.sin(x / 9) * h / 4) < 2) { const o = y * (w * 4 + 1) + 1 + x * 4; raw[o] = 18; raw[o + 1] = 33; raw[o + 2] = 92; raw[o + 3] = 255; }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
async function main() {
  const e = await prisma.employee.findFirstOrThrow({ where: { active: true, role: "SALES" }, orderBy: { code: "asc" } });
  const before = { signatureFile: e.signatureFile, signatureAt: e.signatureAt };
  const who = { id: e.id, code: e.code, name: e.name, role: e.role, extraRoles: e.extraRoles, entityId: e.entityId } as unknown as AgentWho;
  const other = await prisma.employee.findFirstOrThrow({ where: { id: { not: e.id }, active: true }, select: { id: true, signatureFile: true } });
  try {
    assert((await toolList(who)).some((t) => t.name === "set_my_signature"), "工具清单里有 set_my_signature");
    const r = (await callTool(who, "set_my_signature", { pngBase64: `data:image/png;base64,${png(300, 90).toString("base64")}` })).result as { recorded: boolean; width: number; height: number };
    const now = await prisma.employee.findUniqueOrThrow({ where: { id: e.id }, select: { signatureFile: true } });
    assert(r.recorded && r.width === 300 && r.height === 90 && !!now.signatureFile && now.signatureFile !== before.signatureFile && now.signatureFile.startsWith(`sig-${e.code}-`), "PNG 收下，记在调用者自己名下");
    assert((await prisma.employee.findUniqueOrThrow({ where: { id: other.id }, select: { signatureFile: true } })).signatureFile === other.signatureFile, "别人的签名没有动（工具没有“给谁”这个参数）");
    const refuse = async (input: Record<string, unknown>) => callTool(who, "set_my_signature", input).then(() => "taken", (x: Error) => x.message);
    assert((await refuse({ pngBase64: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64") })).includes("SEAL_IMAGE_NOT_PNG"), "SVG 不收（服务器上只存 PNG）");
    assert((await refuse({ pngBase64: png(60, 20).toString("base64") })).includes("SEAL_IMAGE_SIZE"), "太小的图不收");
    assert((await refuse({ pngBase64: "not base64 !!" })).includes("SEAL_IMAGE_NOT_PNG"), "不是 base64 的不收");
  } finally { await prisma.employee.update({ where: { id: e.id }, data: before }); }
  console.log(bad ? `${bad} FAILED` : "ALL OK"); process.exit(bad ? 1 : 0);
}
void main();
