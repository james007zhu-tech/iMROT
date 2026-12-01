"use server";
import { redirect } from "next/navigation";
import { isStaffEmail, signInContact, signInEmployee } from "@/server/auth";
import { blocked, clientAddress, noteFailure, noteSuccess, triesLeft } from "@/server/login-guard";
import { slugOk } from "@/lib/portal";

/** The customers' sign-in, shared by the general door (/portal/login) and each customer's own (/<slug>). */
export async function portalLogin(form: FormData) {
  const login = String(form.get("login")).trim(), from = await clientAddress();
  const door = String(form.get("door") || ""), back = slugOk(door) ? `/portal/at/${door}` : "/portal/login";
  // A colleague at the customers' door (an old home-screen icon opens here): a staff address signs in as staff.
  if (login.includes("@") && (await isStaffEmail(login))) {
    if (blocked(login, from)) redirect("/login?e=wait");
    const r = await signInEmployee(login, String(form.get("password")));
    if (r === "ok") { noteSuccess(login); redirect("/home"); }
    noteFailure(login, from);
    redirect(`/login?e=${r}&left=${triesLeft(login, from)}`);
  }
  if (blocked(`portal:${login}`, from)) redirect(`${back}?e=wait`);
  const ok = await signInContact(login.toUpperCase() === login || !/^[a-z]{2,6}\d{2,}$/i.test(login) ? login : login.toUpperCase(), String(form.get("password")));
  if (ok) noteSuccess(`portal:${login}`); else noteFailure(`portal:${login}`, from);
  const next = String(form.get("next") || "");
  redirect(ok ? (/^\/portal(\/[\w\-./?=&%]*)?$/.test(next) ? next : "/portal") : `${back}?e=1`); // only back into the portal, never to another site
}
