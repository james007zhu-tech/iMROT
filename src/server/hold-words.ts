import { getTranslations } from "next-intl/server";
import { guardWord } from "@/lib/agent";

/** A guardrail's codes ("overQuote:3.2", "longer:60:30") in the reader's words — on the bell, on a paper's seal line, on the order. */
export async function holdWords(codes: string[]): Promise<string[]> {
  const t = await getTranslations("msg");
  return codes.filter(Boolean).map((c) => { const g = guardWord(c); return t.has(`hold_${g.k}`) ? t(`hold_${g.k}`, { v: g.v }) : g.k; });
}
