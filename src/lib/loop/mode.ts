/**
 * Closed-loop reminders stay behind one switch so the branch can merge without pushing anyone.
 *   off     the scheduler does nothing
 *   shadow  rules run and are stored for the admin report; staff are not notified (the default)
 *   on      staff inbox, the bell, and the hard gates (a quote cannot go out without the MD, and so on)
 * Unset means shadow. Production is not changed by this repo.
 */
export type EngineMode = "off" | "shadow" | "on";

/** A customer portal session never reads loops (rule 9). */
export function portalLoopStatus(kind: "staff" | "portal" | "none"): 200 | 403 {
  return kind === "staff" ? 200 : 403;
}

export function loopEngineMode(env: string | undefined = process.env.LOOP_ENGINE): EngineMode {
  const v = (env ?? "shadow").trim().toLowerCase();
  if (v === "off" || v === "on" || v === "shadow") return v;
  return "shadow";
}
