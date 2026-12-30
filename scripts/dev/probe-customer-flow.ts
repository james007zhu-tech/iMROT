/**
 * 按客户定流程 against a real database (朱总 2026-12-29, PRD「按客户定流程」): a KA runs on its own flows, the companies its
 * accounts act for run on them too, everyone else on the standard; only the MD opens and changes a customer's flows; a
 * gate cannot be switched off; the standard playbooks and what the system learns are untouched.
 *   npx tsx scripts/dev/probe-customer-flow.ts
 */
import { prisma } from "../../src/lib/db";
import { onboardAsset } from "../../src/server/alm";
import { createCustomerAtIntake } from "../../src/server/crm";
import { createServiceOrder } from "../../src/server/slm";
import { closeCustomerFlows, customerFlows, forgetFlow, learnPlaybooks, openCustomerFlows, openSteps, orderFlow, playbooks, saveCustomerFlow } from "../../src/server/flow";

const assert = (ok: unknown, what: string) => { if (!ok) throw new Error(`CUSTOMER-FLOW FAIL: ${what}`); console.log(`  ok  ${what}`); };
const fails = async (f: () => Promise<unknown>) => f().then(() => "ran", (e) => (e as Error).message);
const stamp = String(Date.now()).slice(-6);

async function main() {
  const md = await prisma.employee.findFirstOrThrow({ where: { role: "MD", active: true } });
  const eng = await prisma.employee.findFirstOrThrow({ where: { role: "ENGINEER", active: true, kind: "CARBON" } });
  const ka = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Flow ${stamp} KA Co., Ltd.` });
  const kin = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Flow ${stamp} Kin Co., Ltd.` });
  const walk = await createCustomerAtIntake({ actorCode: eng.code, name: `Probe Flow ${stamp} Walk-in Co., Ltd.` });
  await prisma.customer.update({ where: { id: kin.id }, data: { portalWithId: ka.id } });
  const order = async (customerId: string, n: number, mode: "REPAIR" | "PARTNER_REPAIR") => {
    const m = await onboardAsset({ createdByEmployeeCode: eng.code, type: mode === "REPAIR" ? "VFD" : "MOTOR", serialNumber: `PF${stamp}-${n}`, customerId });
    return createServiceOrder({ createdByEmployeeCode: md.code, customerId, mode, assetCodes: [m.code], reportedSymptom: "trips on start", partnerReason: mode === "PARTNER_REPAIR" ? "motor rewinding" : undefined } as Parameters<typeof createServiceOrder>[0]);
  };
  const stdBefore = await playbooks();
  try {
    const oKa = await order(ka.id, 1, "REPAIR"), oKin = await order(kin.id, 2, "PARTNER_REPAIR"), oWalk = await order(walk.id, 3, "REPAIR");
    const rows = async () => { forgetFlow(); const r = await openSteps(); return (no: string) => r.find((x) => x.no === no); };

    console.log("1. before anything is opened: everyone runs on the standard flow");
    let at = await rows();
    assert(at(oKa.no)?.scope === "" && at(oKin.no)?.scope === "" && at(oWalk.no)?.scope === "", "three orders, all on the standard playbook");
    assert((await customerFlows(ka.id)).from === "standard" && (await orderFlow(oKa.no))?.from === "standard", "the customer's page and the order say: standard");

    console.log("2. only the MD gives a customer its own flows");
    assert((await fails(() => openCustomerFlows(ka.id, eng.code))) === "FORBIDDEN", "an engineer is refused");
    const made = await openCustomerFlows(ka.id, md.code);
    assert(made.join() === "PARTNER_REPAIR,REPAIR,TRADE", `the MD opens three flows (${made.join()})`);
    assert((await openCustomerFlows(ka.id, md.code)).length === 0, "opening again makes nothing new");

    console.log("3. the KA's orders, and those of the company its accounts act for, run on them — the walk-in customer does not");
    at = await rows();
    assert(at(oKa.no)?.scope === ka.id && at(oKa.no)?.version === 1, "the KA's order runs on its own flow, version 1");
    assert(at(oKa.no)?.step === "receive", `it stands at the pick-up, which the KA flow always has (${at(oKa.no)?.step})`);
    assert(at(oKin.no)?.scope === ka.id && at(oKin.no)?.playbook === "PARTNER_REPAIR", "the kin company's partner repair runs on the KA's partner-repair flow");
    assert(at(oWalk.no)?.scope === "", "the walk-in customer's order stays on the standard flow");
    const fKa = await orderFlow(oKa.no), fKin = await orderFlow(oKin.no);
    assert(fKa?.from === "own" && fKa.main.length === 11 && fKa.side.length === 0, `own repair: 11 steps on the strip (${fKa?.main.length})`);
    assert(fKa?.main[0].key === "inquiry" && fKa.main[0].state === "done" && fKa.main.find((x) => x.state === "now")?.key === "receive", "the inquiry is done, the pick-up is now");
    assert(fKa?.main.at(-1)?.key === "followUp" && fKa.main.at(-1)?.state === "soon", "the follow-up call is shown as planned");
    assert(fKin?.from === "kin" && fKin.holder === ka.name && fKin.main.length === 13 && fKin.side.length === 3, `partner repair of the kin company: 13 steps + 3 on the supplier's line, following ${fKin?.holder}`);
    const page = await customerFlows(kin.id);
    assert(page.from === "kin" && page.holder?.code === ka.code, "the kin company's page says whose flows it follows");
    assert((await customerFlows(ka.id)).kin.some((k) => k.code === kin.code), "the KA's page lists the company running on its flows");

    console.log("4. the MD changes a flow: a new version, a gate stays on");
    assert((await fails(() => saveCustomerFlow(ka.id, "REPAIR", [{ step: "accept", off: true }], eng.code))) === "FORBIDDEN", "an engineer is refused");
    const r = await saveCustomerFlow(ka.id, "REPAIR", [{ step: "accept", off: true }, { step: "invoice", off: true }, { step: "repair", days: 3 }], md.code);
    assert(r.version === 2 && r.changed.join() === "repair,accept", `version 2; the invoice (a gate) was not switched off (${r.changed.join()})`);
    assert((await saveCustomerFlow(ka.id, "REPAIR", [{ step: "accept", off: true }], md.code)).version === 2, "saving the same again makes no new version");
    const f2 = await orderFlow(oKa.no);
    assert(f2?.version === 2 && !f2.main.some((x) => x.key === "accept") && f2.main.some((x) => x.key === "invoice"), "the order's strip follows at once: no acceptance step, the invoice still there");
    assert((await prisma.playbook.count({ where: { scope: ka.id, key: "REPAIR" } })) === 2 && (await prisma.playbook.count({ where: { scope: ka.id, key: "REPAIR", active: true } })) === 1, "the version before is kept, switched off");

    console.log("5. the standard playbooks are untouched, and the system learns only those");
    await learnPlaybooks();
    const stdAfter = await playbooks();
    assert(Object.keys(stdAfter).length === 5 && JSON.stringify(stdAfter.GENERIC.steps) === JSON.stringify(stdBefore.GENERIC.steps), "the standard playbooks stand as they were");
    assert((await prisma.playbook.findFirstOrThrow({ where: { scope: ka.id, key: "REPAIR", active: true } })).by === md.code, "the customer's flow is still the MD's version");

    console.log("6. back to the standard");
    assert((await fails(() => closeCustomerFlows(ka.id, eng.code))) === "FORBIDDEN", "an engineer is refused");
    assert((await closeCustomerFlows(ka.id, md.code)) === 3, "the MD switches the three flows off");
    at = await rows();
    assert(at(oKa.no)?.scope === "" && at(oKin.no)?.scope === "", "both customers' orders run on the standard again");
    const again = await openCustomerFlows(ka.id, md.code);
    assert(again.length === 3 && (await prisma.playbook.findFirstOrThrow({ where: { scope: ka.id, key: "REPAIR", active: true } })).version === 3, "opened again: a new version after the kept ones");
  } finally {
    await prisma.playbook.deleteMany({ where: { scope: { in: [ka.id, kin.id, walk.id] } } });
    await prisma.customer.update({ where: { id: kin.id }, data: { portalWithId: null } });
    forgetFlow();
  }
  console.log("CUSTOMER-FLOW OK");
}
main().catch((e) => { console.error(e.message ?? e); process.exitCode = 1; }).finally(() => prisma.$disconnect());
