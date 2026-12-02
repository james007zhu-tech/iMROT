"use server";
import { currentEmployee } from "@/server/auth";
import { guarded } from "@/lib/action-result";
import { closeRequest, decideSignup, linkMachine, receiveRequest, reviewSelfRegistered, setPickup } from "@/server/portal-desk";
import { decideLineRegistration } from "@/server/line";

const s = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
export async function decideAction(id: string, approve: boolean, f: FormData) { await guarded(async () => { const me = await currentEmployee(); const r = await decideSignup({ id, actorCode: me.code, approve, note: s(f, "note") }); return r.customerCode ? { ok: r.customerCode, to: `/customers/${r.customerCode}` } : undefined; }, "/customer-requests"); }
export async function decideLineAction(id: string, approve: boolean, f: FormData) { await guarded(async () => { const me = await currentEmployee(); const r = await decideLineRegistration({ id, actorCode: me.code, approve, note: s(f, "note") }); return r.customerCode ? { ok: r.customerCode, to: `/customers/${r.customerCode}` } : undefined; }, "/customer-requests"); }
export async function reviewAction(code: string) { await guarded(async () => { const me = await currentEmployee(); await reviewSelfRegistered({ customerCode: code, actorCode: me.code }); }, "/customer-requests"); }
export async function pickupAction(id: string, f: FormData) { await guarded(async () => { const me = await currentEmployee(); await setPickup({ id, actorCode: me.code, when: s(f, "when"), by: s(f, "by") }); }, `/customer-requests/${id}`); }
export async function linkAction(id: string, line: number, f: FormData) { await guarded(async () => { const me = await currentEmployee(); await linkMachine({ id, actorCode: me.code, line, assetCode: s(f, "assetCode") }); }, `/customer-requests/${id}`); }
export async function receiveAction(id: string, f: FormData) { await guarded(async () => { const me = await currentEmployee(); const no = await receiveRequest({ id, actorCode: me.code, sender: s(f, "sender"), accessories: s(f, "accessories") }); return { ok: no, to: `/customer-requests/${id}` }; }, `/customer-requests/${id}`); }
export async function closeAction(id: string, f: FormData) { await guarded(async () => { const me = await currentEmployee(); await closeRequest({ id, actorCode: me.code, note: s(f, "note") }); return { to: "/customer-requests" }; }, `/customer-requests/${id}`); }
