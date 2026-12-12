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
  // 闭环提醒: shadow by default (LOOP_ENGINE unset). Computes and stores; does not push until LOOP_ENGINE=on.
  if (process.env.LOOP_ENGINE !== "off") {
    const { loopTick } = await import("./server/loop/run");
    const loop = () => loopTick().then((r) => { if (r.planned) console.log(`[loop] ${r.mode} planned ${r.planned}`); }).catch((e) => console.error("[loop] failed", e));
    setTimeout(loop, 90_000);
    setInterval(loop, 5 * 60 * 1000);
  }
  if (process.env.OT_AUTO_CLOSE === "off") return;
  const { autoCloseOvertime } = await import("./server/overtime");
  const run = () => autoCloseOvertime().then((c) => { if (c.length) console.log(`[overtime] closed ${c.join(", ")}`); }).catch((e) => console.error("[overtime] auto close failed", e));
  setTimeout(run, 30_000);
  setInterval(run, 60 * 60 * 1000);
}
