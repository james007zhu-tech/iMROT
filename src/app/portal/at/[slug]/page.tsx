import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { slugOk } from "@/lib/portal";
import { doorAdmin, enterDoorAsAdmin, partnerSession, sessionContactId, sessionEmployeeCode } from "@/server/auth";
import { PortalLoginForm } from "@/components/PortalLoginForm";

export const dynamic = "force-dynamic";

/**
 * A company's own door: portal.ducheng-industrial.com/<code> (朱总 2026-12-22 — customers and suppliers on one domain,
 * dhth / thth / zcth). It shows whose door it is and the sign-in; a code nobody has gets the notice that names no
 * company. The MD signs in here with his own staff account and enters as the DCiT administrator.
 */
export default async function CompanyDoor({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ e?: string }> }) {
  const [{ slug }, { e }] = await Promise.all([params, searchParams]);
  const c = slugOk(slug) ? await prisma.customer.findUnique({ where: { portalSlug: slug }, select: { id: true, name: true, nameLocal: true, portalMembers: { select: { name: true }, orderBy: { code: "asc" } } } }) : null;
  const s = !c && slugOk(slug) ? await prisma.supplier.findFirst({ where: { portalSlug: slug, active: true }, select: { id: true, name: true, nameLocal: true } }) : null;
  if (!c && !s) redirect("/portal/door");
  if (c) {
    const me = await sessionContactId();
    if (me && (await prisma.contact.count({ where: { id: me, customerId: c.id, portalPasswordHash: { not: null } } }))) redirect("/portal");
    if ((await doorAdmin("C"))?.doorId === c.id) redirect("/portal");
  } else if (s) {
    const p = await partnerSession();
    if (p && p.supplierId === s.id) redirect("/partner");
  }
  const u = await getTranslations("ui");
  const staff = await sessionEmployeeCode();
  const boss = staff ? await prisma.employee.findUnique({ where: { code: staff }, select: { role: true, active: true } }) : null;
  const kind = c ? "C" as const : "S" as const, id = (c ?? s)!.id;
  async function enter() {
    "use server";
    if (await enterDoorAsAdmin(kind, id)) redirect(kind === "C" ? "/portal" : "/partner");
    redirect("/portal/door");
  }
  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-white p-4" data-door={kind}>
        <div className="text-xs text-navy/65">{u(c ? "portalDoorOf" : "doorSupplierOf")}</div>
        <div className="mt-1 font-semibold text-navy">{(c ?? s)!.name}</div>
        {(c ?? s)!.nameLocal && <div className="text-sm text-navy/75">{(c ?? s)!.nameLocal}</div>}
        {c?.portalMembers.map((m) => <div key={m.name} className="mt-1 font-semibold text-navy">{m.name}</div>)}
      </div>
      {boss?.active && boss.role === "MD" && (
        <form action={enter} className="space-y-2 rounded-lg border border-navy/30 bg-[#F8FAFC] p-4" data-door-admin>
          <p className="text-sm text-navy/80">{u("doorAdminHint")}</p>
          <button className="w-full rounded bg-navy py-3 text-base font-semibold text-white">{u("doorAdminEnter")}</button>
        </form>
      )}
      <PortalLoginForm e={e} door={slug} kind={kind} />
    </div>
  );
}
