/**
 * 工作钥匙走哪扇门 (朱总 2026-12-20: "所有的硅基员工都无法登录，钥匙不作用" — a bot sent its key to /api/service-orders with
 * Bearer, ApiKey and X-API-Key and got a bare 401). The key is taken in each of those header forms at /api/agent/v1;
 * a wrong, replaced or paused key is still refused; nothing else opens.
 *   set -a && . ./.env && set +a && npx tsx scripts/dev/probe-agent-door.ts
 */
import { prisma } from "../../src/lib/db";
import { agentFromRequest, agentKeyIn, issueAgentKey, setAgentState } from "../../src/server/agent-keys";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`AGENT-DOOR FAIL: ${what}`); console.log(`  ok  ${what}`); };
const req = (h: Record<string, string>) => new Request("http://x/api/agent/v1/me", { headers: h });

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const stamp = String(Date.now()).slice(-5);
  const bot = await prisma.employee.create({ data: { code: `ESTH9${stamp}`, name: `Probe Bot ${stamp}`, role: "SALES", kind: "SILICON", active: true, entityId: md.entityId } as never });
  const { key } = await issueAgentKey({ actorCode: md.code, code: bot.code });
  const who = async (h: Record<string, string>) => { const a = await agentFromRequest(req(h)); return "who" in a ? a.who.code : a.error; };
  assert((await who({ authorization: `Bearer ${key}` })) === bot.code, "Authorization: Bearer <钥匙> —— 通过（文档写的格式）");
  assert((await who({ authorization: `ApiKey ${key}` })) === bot.code && (await who({ authorization: `Token ${key}` })) === bot.code && (await who({ authorization: key })) === bot.code && (await who({ authorization: `bearer  ${key} ` })) === bot.code, "Authorization: ApiKey / Token / 只写钥匙 / 小写 bearer —— 也通过");
  assert((await who({ "x-api-key": key })) === bot.code, "X-API-Key: <钥匙> —— 也通过");
  assert((await who({})) === "AGENT_KEY_MISSING" && (await who({ authorization: "Bearer hello" })) === "AGENT_KEY_MISSING" && (await who({ authorization: `Bearer ${key.slice(0, -1)}X` })) === "AGENT_KEY_UNKNOWN", "没带钥匙、不是钥匙的字符串、差一位的钥匙 —— 都不通过");
  assert(agentKeyIn({ get: (n) => (n === "authorization" ? `Bearer ${key} extra` : null) }) === null && agentKeyIn({ get: (n) => (n === "cookie" ? key : null) }) === null, "钥匙后面跟了别的内容、放在 cookie 里 —— 不认");
  const second = await issueAgentKey({ actorCode: md.code, code: bot.code });
  assert((await who({ authorization: `Bearer ${key}` })) === "AGENT_KEY_UNKNOWN" && (await who({ "x-api-key": second.key })) === bot.code, "重新生成钥匙后：旧钥匙立刻失效，新钥匙可用");
  await setAgentState({ actorCode: md.code, code: bot.code, to: "PAUSED" });
  assert((await who({ authorization: `Bearer ${second.key}` })) === "AGENT_PAUSED", "档案暂停：钥匙被拒，原因写明是暂停");
  await setAgentState({ actorCode: md.code, code: bot.code, to: "OFF", note: "probe" });
  assert((await who({ authorization: `Bearer ${second.key}` })) === "AGENT_KEY_UNKNOWN", "档案停用：钥匙作废");
  console.log("AGENT-DOOR PROBE OK");
}
main().catch((e) => { console.error(e); process.exit(1); }).finally(() => prisma.$disconnect());
