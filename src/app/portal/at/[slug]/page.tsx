import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { slugOk } from "@/lib/portal";
import { sessionContactId } from "@/server/auth";
import { PortalLoginForm } from "@/components/PortalLoginForm";

export const dynamic = "force-dynamic";

/**
 * A customer's own door: customer.ducheng-industrial.com/<slug> (朱总 2026-12-02). It shows whose door it is and the
 * sign-in; a slug nobody has gets the general door — the page never says which customers exist.
 */
export default async function CustomerDoor({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ e?: string }> }) {
  const [{ slug }, { e }] = await Promise.all([params, searchParams]);
  const c = slugOk(slug) ? await prisma.customer.findUnique({ where: { portalSlug: slug }, select: { id: true, name: true, nameLocal: true, portalMembers: { select: { name: true }, orderBy: { code: "asc" } } } }) : null;
  if (!c) redirect("/portal/login");
  const me = await sessionContactId();
  if (me && (await prisma.contact.count({ where: { id: me, customerId: c.id, portalPasswordHash: { not: null } } }))) redirect("/portal");
  const u = await getTranslations("ui");
  return (
    <div className="space-y-3">
      <div className="rounded-lg border bg-white p-4">
        <div className="text-xs text-navy/65">{u("portalDoorOf")}</div>
        <div className="mt-1 font-semibold text-navy">{c.name}</div>
        {c.nameLocal && <div className="text-sm text-navy/75">{c.nameLocal}</div>}
        {c.portalMembers.map((m) => <div key={m.name} className="mt-1 font-semibold text-navy">{m.name}</div>)}
      </div>
      <PortalLoginForm e={e} door={slug} />
    </div>
  );
}
