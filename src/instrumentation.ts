/**
 * Server start hook (Next.js). Runs the overtime month-end close (加班费月结) once shortly after start and then hourly:
 * on or after the 1st (Bangkok time) last month is closed for every legal entity — idempotent, so restarts and several
 * instances are harmless. Set OT_AUTO_CLOSE=off to disable (the MD can still close by hand).
 */
export async function register() {
  // DCiT works on Thailand time: whatever the host says, the server formats and reads dates as Bangkok does
  if (process.env.NEXT_RUNTIME === "nodejs" && !process.env.TZ) process.env.TZ = "Asia/Bangkok";
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // 现金计划: the plan of the month is written within the first hour of the 1st, not when somebody first opens the system
  const { autoCashPlans } = await import("./server/cash-plan");
  const plan = () => autoCashPlans().then((m) => { if (m.length) console.log(`[cash-plan] written ${m.join(", ")}`); }).catch((e) => console.error("[cash-plan] failed", e));
  setTimeout(plan, 45_000);
  setInterval(plan, 60 * 60 * 1000);
  // 调度: every hour the dispatcher writes down where each order stands and relearns the playbooks (FLOW=off to switch it off)
  if (process.env.FLOW !== "off") {
    const { flowTick } = await import("./server/flow");
    const flow = () => flowTick().then((r) => { if (r.entered || r.left || r.learned.length) console.log(`[flow] entered ${r.entered}, left ${r.left}${r.learned.length ? `, relearned ${r.learned.map((l) => `${l.key} v${l.version}`).join(", ")}` : ""}`); }).catch((e) => console.error("[flow] failed", e));
    setTimeout(flow, 75_000);
    setInterval(flow, 60 * 60 * 1000);
  }
  // 芒果 (2026-12-12): the guardrails and everyone's ledger every three minutes — dates pass, papers arrive through the
  // portal and the assistant; every save nudges a pass of its own (AGENT=off to switch it off)
  // the runtime test stands beside the import itself, so the edge bundle leaves this (and sharp, deep below it) out
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.AGENT !== "off") {
    const { sweep } = await import("./server/agent");
    const pass = () => sweep().catch((e) => console.error("[agent] sweep failed", e));
    setTimeout(pass, 20_000);
    setInterval(pass, 3 * 60 * 1000);
  }
  // 合作伙伴 (朱总 2026-12-24): every hour — motor inquiries without a partner go to the motor partner's portal; from the
  // 1st last month's statement of every partner is written, a row per machine (PARTNER_AUTO=off to switch it off)
  // (the runtime test beside the import keeps this — and sharp, deep below it — out of the edge bundle)
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.PARTNER_AUTO !== "off") {
    const partner = async () => {
      try { const out = await (await import("./server/partner-flow")).dispatchAllHandedOver(); if (out.length) console.log(`[partner] 外送 records written from the hand-over: ${out.join(", ")}`); } catch (e) { console.error("[partner] auto dispatch failed", e); }
      try { const sent = await (await import("./server/srm")).sendMotorInquiriesToPartner(); if (sent.length) console.log(`[partner] motor inquiries sent to the partner: ${sent.join(", ")}`); } catch (e) { console.error("[partner] motor inquiries failed", e); }
      try { const st = await (await import("./server/partner-statement")).autoPartnerStatements(); if (st.length) console.log(`[partner] statements written: ${st.join(", ")}`); } catch (e) { console.error("[partner] statements failed", e); }
    };
    setTimeout(partner, 60_000);
    setInterval(partner, 60 * 60 * 1000);
  }
  if (process.env.OT_AUTO_CLOSE === "off") return;
  const { autoCloseOvertime } = await import("./server/overtime");
  const run = () => autoCloseOvertime().then((c) => { if (c.length) console.log(`[overtime] closed ${c.join(", ")}`); }).catch((e) => console.error("[overtime] auto close failed", e));
  setTimeout(run, 30_000);
  setInterval(run, 60 * 60 * 1000);
}
