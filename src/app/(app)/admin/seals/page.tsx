import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { prisma } from "@/lib/db";
import { localIso } from "@/lib/dates";
import { hasRole } from "@/lib/caps";
import { guarded } from "@/lib/action-result";
import { currentEmployee } from "@/server/auth";
import { revokeSeal, verifyUrl } from "@/server/seal";
import { SealPad } from "@/components/SealPad";
import { Flash } from "@/components/Flash";
import { PageHeader, Card, Table, Tag, btnGhost, inputCls } from "@/components/ui";

export const dynamic = "force-dynamic";

/**
 * 公司章和盖章记录 (朱总 2026-12-12 文件带签名和章导出) — the MD only. The company stamp is uploaded here and shown to
 * nobody else; below it, every sealed version of every paper: which, when, whose signatures, on what ground the
 * authorised signature and stamp stood, and its verification code. A version can be withdrawn (撤销) — its PDF stays,
 * its verification page then says it no longer stands.
 */
export default async function Seals({ searchParams }: { searchParams: Promise<{ ok?: string; error?: string; q?: string; page?: string }> }) {
  const sp = await searchParams;
  const [u, c, me] = await Promise.all([getTranslations("ui"), getTranslations("common"), currentEmployee()]);
  if (!hasRole(me, "MD")) notFound();
  const entity = await prisma.legalEntity.findUniqueOrThrow({ where: { id: me.entityId }, select: { stampFile: true, stampAt: true, nameEn: true } });
  const q = (sp.q ?? "").trim(), page = Math.max(1, Number(sp.page) || 1), size = 20;
  const where = q ? { OR: [{ documentNo: { contains: q, mode: "insensitive" as const } }, { code: { contains: q.toUpperCase() } }] } : {};
  const rows = await prisma.docSeal.findMany({ where, orderBy: { createdAt: "desc" }, skip: (page - 1) * size, take: size + 1 });
  const people = new Map((await prisma.employee.findMany({ where: { code: { in: [...new Set(rows.flatMap((r) => [r.preparedBy, r.authorisedBy, r.madeBy]).filter((x): x is string => !!x))] } }, select: { code: true, name: true } })).map((p) => [p.code, p.name]));
  const who = (c: string | null) => (c ? people.get(c) ?? c : "—");

  async function revoke(f: FormData) {
    "use server";
    await guarded(async () => { const a = await currentEmployee(); await revokeSeal({ code: String(f.get("code") ?? ""), actorCode: a.code, reason: String(f.get("reason") ?? "") }); return "sealRevoked"; }, "/admin/seals");
  }
  return (
    <div className="space-y-4">
      <PageHeader title={u("sealsTitle")} />
      <Flash ok={sp.ok === "sealRevoked" ? u("sealRevoked") : sp.ok} error={sp.error} />
      <Card title={<>{u("stampTitle")} <Tag>{u("mdOnly")}</Tag></>}>
        <p className="mb-3 text-xs text-slate">{u("stampHint", { company: entity.nameEn })}</p>
        <SealPad kind="stamp" has={!!entity.stampFile} />
      </Card>
      <Card title={u("sealsLog")}>
        <p className="mb-3 text-xs text-slate">{u("sealsHint")}</p>
        <form className="mb-3 flex flex-wrap gap-2"><input name="q" defaultValue={q} placeholder={u("sealsSearch")} className={`${inputCls} max-w-xs`} /><button className={btnGhost}>{c("search")}</button></form>
        {rows.length === 0 ? <p className="text-sm text-navy/60">{u("sealsNone")}</p> : (
          <Table head={[u("sealColPaper"), u("sealColWhen"), u("sealColPrepared"), u("sealColAuthorised"), u("sealColBasis"), u("sealColCode"), u("sealColState"), ""]}>
            {rows.slice(0, size).map((r) => (
              <tr key={r.id} className={r.revokedAt ? "text-navy/50" : ""}>
                <td className="whitespace-nowrap font-mono"><a className="text-blue hover:underline" href={`/api/documents/${r.documentNo}/sealed?version=${r.code}`} target="_blank" rel="noreferrer">{r.documentNo}</a> <span className="text-xs text-slate">R{r.rev}</span></td>
                <td className="whitespace-nowrap">{localIso(r.createdAt)?.slice(0, 16).replace("T", " ")}</td>
                <td className="whitespace-nowrap">{who(r.preparedBy)}</td>
                <td className="whitespace-nowrap">{who(r.authorisedBy)}</td>
                <td className="whitespace-nowrap">{u(`sealBasis_${r.basis}`)}</td>
                <td className="whitespace-nowrap font-mono text-xs"><a className="text-blue hover:underline" href={verifyUrl(r.code)} target="_blank" rel="noreferrer">{r.code}</a></td>
                <td className="whitespace-nowrap">{r.revokedAt ? <Tag hot>{u("sealStateRevoked")}</Tag> : r.supersededAt ? <Tag>{u("sealStateSuperseded")}</Tag> : <Tag>{u("sealStateValid")}</Tag>}</td>
                <td className="text-right">{r.revokedAt ? <span className="text-xs">{r.revokeReason}</span> : (
                  <form action={revoke} className="flex items-center justify-end gap-2"><input type="hidden" name="code" value={r.code} /><input name="reason" required minLength={2} placeholder={u("sealRevokeWhy")} className={`${inputCls} w-40`} /><button className={btnGhost}>{u("sealRevoke")}</button></form>
                )}</td>
              </tr>
            ))}
          </Table>
        )}
        <div className="mt-3 flex gap-2 text-sm">{page > 1 ? <a className="text-blue underline" href={`?q=${encodeURIComponent(q)}&page=${page - 1}`}>←</a> : null}{rows.length > size ? <a className="text-blue underline" href={`?q=${encodeURIComponent(q)}&page=${page + 1}`}>→</a> : null}</div>
      </Card>
    </div>
  );
}
