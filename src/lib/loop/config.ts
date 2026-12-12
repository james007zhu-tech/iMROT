/**
 * Every threshold the reminder engine reads. Nothing in the rule code uses a literal day-count;
 * the monthly review on the 5th changes these rows. Defaults are the recommended answers
 * (Q1–Q18 and the A-class J/K points). A flat 50 % margin is the fallback only: live orders
 * keep the per-mode floor already stored on ModeRule (see marginFloorFor).
 */

export type EditableBy = "MD" | "ADMIN";
export type ValueType = "string" | "number" | "bool" | "csv";

export interface ConfigItem {
  key: string;
  value: string | number | boolean;
  type: ValueType;
  editableBy: EditableBy;
  /** unit code, translated in the loop namespace */
  unit: string;
  phase: "P0" | "P1" | "P2";
}

export const CONFIG_ITEMS: ConfigItem[] = [
  { key: "calendar.workweek", value: "MON-FRI", type: "string", editableBy: "ADMIN", unit: "enum", phase: "P0" },
  { key: "calendar.work_start", value: "08:30", type: "string", editableBy: "ADMIN", unit: "time", phase: "P0" },
  { key: "calendar.work_end", value: "17:30", type: "string", editableBy: "ADMIN", unit: "time", phase: "P0" },
  { key: "esc.interval_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P0" },
  { key: "esc.l1_resolver", value: "MANAGER_CHAIN_THEN_MD", type: "string", editableBy: "MD", unit: "enum", phase: "P0" },
  { key: "notify.offhours_urgent_push", value: false, type: "bool", editableBy: "MD", unit: "bool", phase: "P0" },
  { key: "notify.batch_times", value: "09:00,13:30,16:30", type: "csv", editableBy: "ADMIN", unit: "time", phase: "P0" },
  { key: "digest.ds_time", value: "08:30", type: "string", editableBy: "MD", unit: "time", phase: "P0" },
  { key: "digest.ds_channel", value: "WX+IN", type: "string", editableBy: "MD", unit: "enum", phase: "P0" },
  { key: "g1.fix_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P0" },
  { key: "col.overdue_basis", value: "CALENDAR", type: "string", editableBy: "MD", unit: "enum", phase: "P0" },
  { key: "col.n1_before_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P0" },
  { key: "col.promise_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P0" },
  { key: "col.n3_days", value: 7, type: "number", editableBy: "MD", unit: "day", phase: "P0" },
  { key: "col.n4_days", value: 30, type: "number", editableBy: "MD", unit: "day", phase: "P0" },
  { key: "col.n5_days", value: 60, type: "number", editableBy: "MD", unit: "day", phase: "P0" },
  { key: "shadow.max_per_user_per_day", value: 8, type: "number", editableBy: "ADMIN", unit: "count", phase: "P0" },
  { key: "quote.deadline_warn_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "quote.ds_stall_wd", value: 0, type: "number", editableBy: "MD", unit: "wd", phase: "P1" },
  { key: "quote.first_followup_wd", value: 3, type: "number", editableBy: "MD", unit: "wd", phase: "P1" },
  { key: "quote.expiry_warn_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "quote.lost_policy", value: "REMIND_ONLY", type: "string", editableBy: "MD", unit: "enum", phase: "P1" },
  { key: "quote.lost_after_follows", value: 3, type: "number", editableBy: "MD", unit: "count", phase: "P1" },
  { key: "quote.cost_change_pct", value: 5, type: "number", editableBy: "MD", unit: "pct", phase: "P1" },
  { key: "quote.margin_floor", value: 50, type: "number", editableBy: "MD", unit: "pct", phase: "P1" },
  { key: "quote.use_mode_floors", value: true, type: "bool", editableBy: "MD", unit: "bool", phase: "P1" },
  { key: "quote.reprice_mode", value: "KEEP_MARGIN_PCT", type: "string", editableBy: "MD", unit: "enum", phase: "P1" },
  { key: "quote.minor_weekly_digest", value: true, type: "bool", editableBy: "MD", unit: "bool", phase: "P1" },
  { key: "quote.post_po_policy", value: "LOG_AND_REMIND_SALES", type: "string", editableBy: "MD", unit: "enum", phase: "P1" },
  { key: "quote.require_ds_for_all", value: true, type: "bool", editableBy: "MD", unit: "bool", phase: "P1" },
  { key: "qc.leadtime_nudge_h", value: 4, type: "number", editableBy: "MD", unit: "hour", phase: "P1" },
  { key: "qc.leadtime_deadline_wd", value: 1, type: "number", editableBy: "MD", unit: "wd", phase: "P1" },
  { key: "qc.send_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rep.vendor_idle_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rep.run_confirm_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rep.invoice_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "col.ar_hold_closes_repair", value: true, type: "bool", editableBy: "MD", unit: "bool", phase: "P1" },
  { key: "rework.identify_rule", value: "SAME_ASSET_WITHIN_WARRANTY", type: "string", editableBy: "MD", unit: "enum", phase: "P1" },
  { key: "rework.default_commit_wd", value: 3, type: "number", editableBy: "MD", unit: "wd", phase: "P1" },
  { key: "rework.max_commit_wd", value: 5, type: "number", editableBy: "MD", unit: "wd", phase: "P1" },
  { key: "rework.apology_by", value: "EOD", type: "string", editableBy: "ADMIN", unit: "enum", phase: "P1" },
  { key: "rework.commit_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rca.close_wd", value: 5, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rca.escalate_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P1" },
  { key: "rca.require_ds_ack", value: true, type: "bool", editableBy: "MD", unit: "bool", phase: "P1" },
  { key: "rfq.catalog_wd", value: 2, type: "number", editableBy: "MD", unit: "wd", phase: "P2" },
  { key: "rfq.nonstd_wd", value: 5, type: "number", editableBy: "MD", unit: "wd", phase: "P2" },
  { key: "rfq.nudge_before_h", value: 4, type: "number", editableBy: "ADMIN", unit: "hour", phase: "P2" },
  { key: "rfq.close_notice_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "rfq.notice_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "po.confirm_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "po.stockin_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "so.ship_warn_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "so.sign_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "so.accept_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "st.reply_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "st.diff_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "st.send_by_wd", value: 3, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "rec.confirm_before_wd", value: 1, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "rec.notify_wd", value: 2, type: "number", editableBy: "ADMIN", unit: "wd", phase: "P2" },
  { key: "rec.talent_retention_months", value: 12, type: "number", editableBy: "MD", unit: "month", phase: "P2" },
  { key: "guard.keywords.pressure", value: "别家更便宜,再降点,还在比,cheaper elsewhere,lower your price,still comparing,ถูกกว่า,ลดอีก,ยังเทียบ", type: "csv", editableBy: "ADMIN", unit: "list", phase: "P2" },
  { key: "guard.keywords.personal", value: "年龄,性别,外貌,婚育,怀孕,已婚,age,gender,appearance,pregnant,marital,อายุ,เพศ,หน้าตา,ตั้งครรภ์", type: "csv", editableBy: "ADMIN", unit: "list", phase: "P2" },
  { key: "guard.keywords.blame", value: "因为零件,因为您使用,因为你使用,your misuse,because of the parts,เพราะอะไหล่,เพราะคุณใช้", type: "csv", editableBy: "ADMIN", unit: "list", phase: "P1" },
];

const WEEK: Record<string, number[]> = {
  "MON-FRI": [1, 2, 3, 4, 5],
  "MON-SAT": [1, 2, 3, 4, 5, 6],
  "MON-SUN": [1, 2, 3, 4, 5, 6, 7],
};

export interface LoopConfig {
  workweek: number[];
  workweekCode: string;
  workStart: string;
  workEnd: string;
  escIntervalWd: number;
  l1Resolver: string;
  offhoursUrgent: boolean;
  batchTimes: string[];
  digestTime: string;
  digestChannel: string;
  g1FixWd: number;
  overdueBasis: "CALENDAR" | "WORKDAY";
  n1BeforeWd: number;
  promiseWd: number;
  n3Days: number;
  n4Days: number;
  n5Days: number;
  shadowMax: number;
  deadlineWarnWd: number;
  dsStallWd: number;
  firstFollowupWd: number;
  expiryWarnWd: number;
  lostPolicy: string;
  lostAfterFollows: number;
  costChangePct: number;
  marginFloor: number;
  useModeFloors: boolean;
  repriceMode: "KEEP_MARGIN_PCT" | "KEEP_MARGIN_AMT" | "NONE";
  minorWeekly: boolean;
  postPoPolicy: string;
  requireDsForAll: boolean;
  leadtimeNudgeH: number;
  leadtimeDeadlineWd: number;
  qcSendWd: number;
  vendorIdleWd: number;
  runConfirmWd: number;
  invoiceWd: number;
  arHoldClosesRepair: boolean;
  reworkIdentify: string;
  reworkDefaultCommitWd: number;
  reworkMaxCommitWd: number;
  reworkApologyBy: string;
  reworkCommitWd: number;
  rcaCloseWd: number;
  rcaEscalateWd: number;
  rcaRequireDsAck: boolean;
  rfqCatalogWd: number;
  rfqNonstdWd: number;
  rfqNudgeH: number;
  rfqCloseNoticeWd: number;
  rfqNoticeWd: number;
  poConfirmWd: number;
  poStockinWd: number;
  shipWarnWd: number;
  signWd: number;
  acceptWd: number;
  stReplyWd: number;
  stDiffWd: number;
  stSendByWd: number;
  recConfirmBeforeWd: number;
  recNotifyWd: number;
  talentMonths: number;
  guardPressure: string[];
  guardPersonal: string[];
  guardBlame: string[];
}

function baseMap(): Record<string, string | number | boolean> {
  const m: Record<string, string | number | boolean> = {};
  for (const i of CONFIG_ITEMS) m[i.key] = i.value;
  return m;
}

function csv(v: string | number | boolean): string[] {
  return String(v).split(",").map((s) => s.trim()).filter(Boolean);
}

/** Overlay saved rows onto the defaults. Unknown keys are ignored. Percent keys stay as fractions. */
export function readConfig(overrides: Record<string, unknown> = {}): LoopConfig {
  const m = baseMap();
  for (const [k, v] of Object.entries(overrides)) {
    if (!(k in m) || v == null) continue;
    const item = CONFIG_ITEMS.find((i) => i.key === k)!;
    if (item.type === "number") m[k] = Number(v);
    else if (item.type === "bool") m[k] = v === true || v === "true" || v === 1 || v === "1";
    else m[k] = String(v);
  }
  const week = WEEK[String(m["calendar.workweek"])] ?? WEEK["MON-FRI"];
  const reprice = String(m["quote.reprice_mode"]);
  return {
    workweek: week,
    workweekCode: String(m["calendar.workweek"]),
    workStart: String(m["calendar.work_start"]),
    workEnd: String(m["calendar.work_end"]),
    escIntervalWd: Number(m["esc.interval_wd"]),
    l1Resolver: String(m["esc.l1_resolver"]),
    offhoursUrgent: Boolean(m["notify.offhours_urgent_push"]),
    batchTimes: csv(m["notify.batch_times"]),
    digestTime: String(m["digest.ds_time"]),
    digestChannel: String(m["digest.ds_channel"]),
    g1FixWd: Number(m["g1.fix_wd"]),
    overdueBasis: String(m["col.overdue_basis"]) === "WORKDAY" ? "WORKDAY" : "CALENDAR",
    n1BeforeWd: Number(m["col.n1_before_wd"]),
    promiseWd: Number(m["col.promise_wd"]),
    n3Days: Number(m["col.n3_days"]),
    n4Days: Number(m["col.n4_days"]),
    n5Days: Number(m["col.n5_days"]),
    shadowMax: Number(m["shadow.max_per_user_per_day"]),
    deadlineWarnWd: Number(m["quote.deadline_warn_wd"]),
    dsStallWd: Number(m["quote.ds_stall_wd"]),
    firstFollowupWd: Number(m["quote.first_followup_wd"]),
    expiryWarnWd: Number(m["quote.expiry_warn_wd"]),
    lostPolicy: String(m["quote.lost_policy"]),
    lostAfterFollows: Number(m["quote.lost_after_follows"]),
    costChangePct: Number(m["quote.cost_change_pct"]) / 100,
    marginFloor: Number(m["quote.margin_floor"]) / 100,
    useModeFloors: Boolean(m["quote.use_mode_floors"]),
    repriceMode: reprice === "KEEP_MARGIN_AMT" || reprice === "NONE" ? reprice : "KEEP_MARGIN_PCT",
    minorWeekly: Boolean(m["quote.minor_weekly_digest"]),
    postPoPolicy: String(m["quote.post_po_policy"]),
    requireDsForAll: Boolean(m["quote.require_ds_for_all"]),
    leadtimeNudgeH: Number(m["qc.leadtime_nudge_h"]),
    leadtimeDeadlineWd: Number(m["qc.leadtime_deadline_wd"]),
    qcSendWd: Number(m["qc.send_wd"]),
    vendorIdleWd: Number(m["rep.vendor_idle_wd"]),
    runConfirmWd: Number(m["rep.run_confirm_wd"]),
    invoiceWd: Number(m["rep.invoice_wd"]),
    arHoldClosesRepair: Boolean(m["col.ar_hold_closes_repair"]),
    reworkIdentify: String(m["rework.identify_rule"]),
    reworkDefaultCommitWd: Number(m["rework.default_commit_wd"]),
    reworkMaxCommitWd: Number(m["rework.max_commit_wd"]),
    reworkApologyBy: String(m["rework.apology_by"]),
    reworkCommitWd: Number(m["rework.commit_wd"]),
    rcaCloseWd: Number(m["rca.close_wd"]),
    rcaEscalateWd: Number(m["rca.escalate_wd"]),
    rcaRequireDsAck: Boolean(m["rca.require_ds_ack"]),
    rfqCatalogWd: Number(m["rfq.catalog_wd"]),
    rfqNonstdWd: Number(m["rfq.nonstd_wd"]),
    rfqNudgeH: Number(m["rfq.nudge_before_h"]),
    rfqCloseNoticeWd: Number(m["rfq.close_notice_wd"]),
    rfqNoticeWd: Number(m["rfq.notice_wd"]),
    poConfirmWd: Number(m["po.confirm_wd"]),
    poStockinWd: Number(m["po.stockin_wd"]),
    shipWarnWd: Number(m["so.ship_warn_wd"]),
    signWd: Number(m["so.sign_wd"]),
    acceptWd: Number(m["so.accept_wd"]),
    stReplyWd: Number(m["st.reply_wd"]),
    stDiffWd: Number(m["st.diff_wd"]),
    stSendByWd: Number(m["st.send_by_wd"]),
    recConfirmBeforeWd: Number(m["rec.confirm_before_wd"]),
    recNotifyWd: Number(m["rec.notify_wd"]),
    talentMonths: Number(m["rec.talent_retention_months"]),
    guardPressure: csv(m["guard.keywords.pressure"]),
    guardPersonal: csv(m["guard.keywords.personal"]),
    guardBlame: csv(m["guard.keywords.blame"]),
  };
}

export const defaultConfig = () => readConfig();

/** Per-mode floors already live in src/lib/modes.ts. The flat config value is the fallback. */
export function marginFloorFor(mode: string | undefined, cfg: LoopConfig, modeFloors: Record<string, number>): number {
  if (cfg.useModeFloors && mode && modeFloors[mode] != null) return modeFloors[mode];
  return cfg.marginFloor;
}
