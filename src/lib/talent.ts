/**
 * 人才池 — the rules (朱总 2026-12-01: "HR 进行简历筛选与存档和面试进度跟进，最终沉淀出我们真正的人才池 … 按照公司发展的阶段来进行
 * 关怀，适时沟通，确保能够在合适的时候招聘进来").
 *
 * A candidate's file moves through stages; where it ends is said, never left open:
 *   NEW 新简历 → SCREENED 初筛通过 → INTERVIEW 面试中 → OFFER 已发录用 → HIRED 已入职
 *   at any point: POOL 人才池 (fits, not now — needs the date of the next contact), REJECTED 不合适 / WITHDREW 对方放弃 (need the reason)
 * A person in the pool is never just parked: the file says when to get in touch next, and the bell says so on that day.
 */
export const STAGES = ["NEW", "SCREENED", "INTERVIEW", "OFFER", "HIRED", "POOL", "REJECTED", "WITHDREW"] as const;
export type Stage = (typeof STAGES)[number];
export const TABS = { screening: ["NEW", "SCREENED"], interview: ["INTERVIEW", "OFFER"], pool: ["POOL"], closed: ["HIRED", "REJECTED", "WITHDREW"] } as const satisfies Record<string, readonly Stage[]>;
export type Tab = keyof typeof TABS;
export const tabOf = (s: string): Tab => (Object.keys(TABS) as Tab[]).find((t) => (TABS[t] as readonly string[]).includes(s)) ?? "screening";
export const INTERVIEW_RESULTS = ["PENDING", "PASS", "FAIL", "HOLD"] as const;

/** Where a file may go from where it is. A closed file can be opened again (back to the pool or to screening) — people come back. */
export function nextStages(s: string): Stage[] {
  switch (s) {
    case "NEW": return ["SCREENED", "POOL", "REJECTED", "WITHDREW"];
    case "SCREENED": return ["INTERVIEW", "POOL", "REJECTED", "WITHDREW"];
    case "INTERVIEW": return ["OFFER", "POOL", "REJECTED", "WITHDREW"];
    case "OFFER": return ["HIRED", "POOL", "REJECTED", "WITHDREW"];
    case "POOL": return ["INTERVIEW", "OFFER", "REJECTED", "WITHDREW"]; // screened already: the time has come, or it never will
    case "HIRED": return [];
    default: return ["NEW", "POOL"]; // REJECTED, WITHDREW
  }
}

/** What a move needs before it is taken: a code the page translates, or null. */
export function moveProblem(from: string, to: string, d: { reason?: string; nextContactAt?: string | null }): string | null {
  if (!nextStages(from).includes(to as Stage)) return "TALENT_NO_SUCH_MOVE";
  if ((to === "REJECTED" || to === "WITHDREW") && !d.reason?.trim()) return "TALENT_REASON_REQUIRED";
  if (to === "POOL" && !d.nextContactAt) return "TALENT_NEXT_CONTACT_REQUIRED";
  return null;
}

/** Days until the next contact (negative = overdue); null when none is set or the file is not in the pool. */
export function contactDue(c: { stage: string; nextContactAt: Date | null }, today: Date): number | null {
  if (c.stage !== "POOL" || !c.nextContactAt) return null;
  return Math.round((Date.UTC(c.nextContactAt.getUTCFullYear(), c.nextContactAt.getUTCMonth(), c.nextContactAt.getUTCDate()) - Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate())) / 86_400_000);
}
