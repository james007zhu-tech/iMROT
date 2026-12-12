/**
 * Monthly review figures, computed in memory from the rows the engine already holds
 * so a dashboard never writes its own query. The catalog entries in metrics.ts call the database
 * and then this.
 */

export interface MetricEvent { ruleId: string; status: string; level: number; sentAt?: string | null; resolvedAt?: string | null; resolution?: string | null }
export interface MetricLoop { type: string; openedAt: string; closedAt?: string | null; nextActionDueAt?: string | null; ownerId?: string | null; status: string }

export interface LoopStats {
  hitRate: number;
  falseRate: number;
  escalationRate: number;
  overdue: number;
  broken: number;
  avgCloseHours: number;
  sent: number;
  acted: number;
}

export function loopStats(events: MetricEvent[], loops: MetricLoop[], today: string): LoopStats {
  const sent = events.filter((e) => e.status !== "SHADOW" && e.status !== "CANCELLED");
  const acted = sent.filter((e) => e.resolution === "LOOP_ADVANCED" || e.resolution === "LOOP_CLOSED" || e.resolution === "USER_DONE");
  const na = sent.filter((e) => e.resolution === "USER_NOT_APPLICABLE");
  const escal = sent.filter((e) => e.level > 0);
  const closed = loops.filter((l) => l.closedAt);
  const hours = closed.map((l) => (Date.parse(l.closedAt!) - Date.parse(l.openedAt)) / 3_600_000);
  const overdue = loops.filter((l) => !l.closedAt && l.nextActionDueAt && l.nextActionDueAt < today).length;
  const broken = loops.filter((l) => !l.closedAt && !l.ownerId).length;
  const div = (a: number, b: number) => (b ? Math.round((a / b) * 1000) / 1000 : 0);
  return {
    hitRate: div(acted.length, sent.length),
    falseRate: div(na.length, sent.length),
    escalationRate: div(escal.length, sent.length),
    overdue,
    broken,
    avgCloseHours: hours.length ? Math.round((hours.reduce((s, n) => s + n, 0) / hours.length) * 10) / 10 : 0,
    sent: sent.length,
    acted: acted.length,
  };
}

export function perUserPerDay(events: { recipientId: string; dueAt: string; status: string }[]): Record<string, number> {
  const m: Record<string, number> = {};
  for (const e of events) {
    if (e.status === "CANCELLED") continue;
    const day = e.dueAt.slice(0, 10);
    const k = `${e.recipientId}:${day}`;
    m[k] = (m[k] ?? 0) + 1;
  }
  return m;
}
