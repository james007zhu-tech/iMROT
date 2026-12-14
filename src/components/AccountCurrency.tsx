"use client";
import { useEffect } from "react";

/** 帐目明细: picking a bank account sets the currency it is kept in (a cash box may hold any); the person can still see and change it. */
export function AccountCurrency({ formId }: { formId: string }) {
  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    const acc = form?.elements.namedItem("account") as HTMLSelectElement | null, ccy = form?.elements.namedItem("currency") as HTMLSelectElement | null;
    if (!acc || !ccy) return;
    const sync = () => { const raw = /^[^-]+-([A-Z]{3})-/.exec(acc.value)?.[1], c = raw === "RMB" ? "CNY" : raw; if (c && [...ccy.options].some((o) => o.value === c)) ccy.value = c; };
    acc.addEventListener("change", sync);
    return () => acc.removeEventListener("change", sync);
  }, [formId]);
  return null;
}
