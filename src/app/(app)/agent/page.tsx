import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { currentEmployee } from "@/server/auth";
import { hasRole } from "@/lib/caps";
import { localIso } from "@/lib/dates";
import { guardWord, MANGO_CODE, type Why } from "@/lib/agent";
import { ledgerFor, mangoToday } from "@/server/agent";
import { agentKeyList } from "@/server/agent-keys";
import { AgentKeys } from "@/components/AgentKeys";
import { Card, PageHeader, Table } from "@/components/ui";

export const dynamic = "force-dynamic";

/**
 * 芒果工作台 (朱总 2026-12-12: "不要凡是等我的批复，在符合规则的情况下就往前走"). For the MD: what 芒果 (ESTH26000)
 * approved on its own today and why each passed, the rules it goes by, and what it left for the MD — with the reason
 * each one did not pass. The MD checks the work here instead of approving it one item at a time.
 */
export default async function AgentDesk() {
  const me = await currentEmployee();
  if (!hasRole(me, "MD")) redirect("/no-access?roles=MD");
  const [t, m] = await Promise.all([getTranslations("agent"), getTranslations("msg")]);
  const [done, ledger, keys] = await Promise.all([mangoToday(), ledgerFor(me), agentKeyList()]);
  const api = `${process.env.PUBLIC_BASE_URL?.replace(/\/$/, "") || "https://opth.ducheng-industrial.com"}/api/agent/v1`;
  const left = ledger.open.filter((d) => ((d.why as Why[] | null) ?? []).some((w) => w.k === "hold"));
  const holdText = (w: Why) => { const g = guardWord(w.v ?? ""); return m.has(`hold_${g.k}`) ? m(`hold_${g.k}`, { v: g.v }) : g.k; };
  const hhmm = (d: Date) => (localIso(d) ?? "").slice(11, 16);
  return (
    <div className="space-y-4">
      <PageHeader title={t("title")} />
      <p className="text-sm text-navy/70">{t("subtitle", { code: MANGO_CODE })}</p>
      <Card title={t("today", { n: done.length })}>
        {done.length === 0 ? <p className="text-sm text-navy/60">{t("todayNone")}</p> : (
          <Table head={[t("time"), t("what"), t("ref"), t("note")]}>
            {done.map((a, i) => <tr key={i} data-mango-did={a.action}><td className="whitespace-nowrap">{hhmm(a.at)}</td><td>{t.has(`act_${a.action}`) ? t(`act_${a.action}`) : a.action}</td><td className="font-mono">{a.target}</td><td className="text-xs text-navy/70">{(a.detail as { note?: string } | null)?.note ?? ""}</td></tr>)}
          </Table>)}
      </Card>
      <Card title={t("leftTitle", { n: left.length })}>
        {left.length === 0 ? <p className="text-sm text-navy/60">{t("leftNone")}</p> : (
          <Table head={[t("ref"), t("who"), t("why"), ""]}>
            {left.map((d) => <tr key={d.id} data-left={d.kind}><td className="font-mono">{d.ref}</td><td>{d.who}</td><td className="text-sm text-alert-ink">{((d.why as Why[] | null) ?? []).filter((w) => w.k === "hold").map(holdText).join("；")}</td><td><a href={`/go/${d.id}`} className="text-blue underline-offset-2 hover:underline">{t("open")}</a></td></tr>)}
          </Table>)}
      </Card>
      <Card title={t("keysTitle", { n: keys.length })}>
        <div id="keys" className="scroll-mt-24"><AgentKeys api={api} rows={keys.map((k) => ({ ...k, key: k.key ? { ...k.key, createdAt: k.key.createdAt.toISOString(), lastUsedAt: k.key.lastUsedAt?.toISOString() ?? null } : null }))} /></div>
      </Card>
      <Card title={t("rulesTitle")}>
        <ul className="list-disc space-y-1.5 pl-5 text-sm text-navy/85">
          {["po", "pay", "receipt", "seal", "never", "off"].map((k) => <li key={k}>{t(`rule_${k}`)}</li>)}
        </ul>
      </Card>
    </div>
  );
}
