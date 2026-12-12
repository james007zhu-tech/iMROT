/** Who receives a planned reminder. Duties sit on top of the six roles; the old ADMIN role is not a separate permission. */

export interface StaffRow { id: string; role: string; duties: string[]; managerId: string | null }

export function resolveRecipients(role: string, staff: StaffRow[], ctx: { ownerId?: string | null; salesId?: string | null; requesterId?: string | null; engineerId?: string | null } = {}): string[] {
  const ids = (pred: (s: StaffRow) => boolean, n = 5) => staff.filter(pred).map((s) => s.id).slice(0, n);
  const mds = ids((s) => s.role === "MD", 3);
  if (role === "DONGSHENG") return mds;
  if (role === "REQUESTER" && ctx.requesterId) return [ctx.requesterId];
  if (role === "OWNER" && ctx.ownerId) return [ctx.ownerId];
  if (role === "SALES" || role === "KAM") return ctx.salesId ? [ctx.salesId] : ids((s) => s.role === "SALES");
  if (role === "FINANCE") return ids((s) => s.role === "FINANCE");
  if (role === "ENGINEER") return ctx.engineerId ? [ctx.engineerId] : ids((s) => s.role === "ENGINEER");
  if (role === "PURCHASER") return ids((s) => s.role === "PURCHASING" || s.duties.includes("PURCHASER"));
  if (role === "WAREHOUSE") return ids((s) => s.duties.includes("WAREHOUSE") || s.role === "PURCHASING", 3);
  if (role === "RECRUITER") return ids((s) => s.role === "HR" || s.duties.includes("RECRUITER"));
  if (role === "SUPERVISOR") {
    const owner = staff.find((s) => s.id === ctx.ownerId);
    if (owner?.managerId) return [owner.managerId];
    return mds.slice(0, 1);
  }
  return mds.slice(0, 1);
}
