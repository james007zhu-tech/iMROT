"use server";
import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { prisma } from "@/lib/db";
import { enterDoorAsAdmin, isStaffEmail, signInContact, signInEmployee, signInPartner, signOut } from "@/server/auth";
import { blocked, clientAddress, noteFailure, noteSuccess, triesLeft } from "@/server/login-guard";
import { onPortalHost, slugOk } from "@/lib/portal";

/** The customers' sign-in, shared by the general door (/portal/login) and each customer's own (/<slug>). */
export async function portalLogin(form: FormData) {
  const login = String(form.get("login")).trim(), from = await clientAddress();
  const door = String(form.get("door") || ""), back = slugOk(door) ? `/portal/at/${door}` : "/portal/login";
  // A colleague at the customers' door (an old home-screen icon opens here): a staff address signs in as staff.
  if (login.includes("@") && (await isStaffEmail(login))) {
    if (blocked(login, from)) redirect(onPortalHost((await headers()).get("host")) ? `${back}?e=wait` : "/login?e=wait");
    const r = await signInEmployee(login, String(form.get("password")));
    if (r === "ok") {
      noteSuccess(login);
      // 管理员进门 (朱总 2026-12-22): the MD signs in at a company's door with his own account and enters as the DCiT administrator
      const house = slugOk(door) ? (await prisma.customer.findUnique({ where: { portalSlug: door }, select: { id: true } })) : null;
      const shop = !house && slugOk(door) ? await prisma.supplier.findFirst({ where: { portalSlug: door, active: true }, select: { id: true } }) : null;
      if ((house || shop) && (await enterDoorAsAdmin(house ? "C" : "S", (house ?? shop)!.id))) redirect(house ? "/portal" : "/partner");
      // any other colleague: the staff system is not on the portal's host — nothing to do here
      if (onPortalHost((await headers()).get("host"))) { await signOut(); redirect(`${back}?e=1`); }
      redirect("/home");
    }
    noteFailure(login, from);
    if (onPortalHost((await headers()).get("host"))) redirect(`${back}?e=1`); // the staff sign-in page is not on the portal's host
    redirect(`/login?e=${r}&left=${triesLeft(login, from)}`);
  }
  // a supplier's door: the partners' sign-in (STH…-1)
  if (slugOk(door) && String(form.get("kind")) === "S") {
    if (blocked(`partner:${login}`, from)) redirect(`${back}?e=wait`);
    const okP = await signInPartner(login, String(form.get("password")));
    if (okP) noteSuccess(`partner:${login}`); else noteFailure(`partner:${login}`, from);
    redirect(okP ? "/partner" : `${back}?e=1`);
  }
  if (blocked(`portal:${login}`, from)) redirect(`${back}?e=wait`);
  const ok = await signInContact(login.toUpperCase() === login || !/^[a-z]{2,6}\d{2,}$/i.test(login) ? login : login.toUpperCase(), String(form.get("password")));
  if (ok) noteSuccess(`portal:${login}`); else noteFailure(`portal:${login}`, from);
  const next = String(form.get("next") || "");
  redirect(ok ? (/^\/portal(\/[\w\-./?=&%]*)?$/.test(next) ? next : "/portal") : `${back}?e=1`); // only back into the portal, never to another site
}
