"use client";
/**
 * 供应商档案: the country and the currency, side by side. The currency follows the country (a Chinese supplier is paid
 * in yuan, a Japanese one in yen) until the person picks one themselves — then it stays theirs.
 */
import { useEffect, useRef, useState } from "react";
import { CURRENCIES, currencyFor } from "@/lib/supplier";
import { Field, inputCls } from "@/components/ui";

export function SupplierCountry({ country, currency, countries, labels }: { country: string; currency?: string | null; countries: { code: string; name: string }[]; labels: { country: string; currency: string } }) {
  const [c, setC] = useState(country), [cur, setCur] = useState(currency || currencyFor(country)), [own, setOwn] = useState(!!currency);
  // a save that failed puts the typed values back into the page (FormMemory): take them over, or the next change would undo them
  const a = useRef<HTMLSelectElement>(null), b = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    const back = () => { if (a.current && b.current) { setC(a.current.value); setCur(b.current.value); setOwn(true); } };
    window.addEventListener("draft-restored", back);
    return () => window.removeEventListener("draft-restored", back);
  }, []);
  const list = countries.some((x) => x.code === c) ? countries : [...countries, { code: c, name: c }];
  const money = (CURRENCIES as readonly string[]).includes(cur) ? CURRENCIES : [...CURRENCIES, cur];
  return (
    <>
      <Field label={labels.country}><select ref={a} name="countryCode" value={c} onChange={(e) => { setC(e.target.value); if (!own) setCur(currencyFor(e.target.value)); }} className={inputCls}>{list.map((x) => <option key={x.code} value={x.code}>{x.code} · {x.name}</option>)}</select></Field>
      <Field label={labels.currency}><select ref={b} name="currency" value={cur} onChange={(e) => { setCur(e.target.value); setOwn(true); }} className={inputCls}>{money.map((x) => <option key={x}>{x}</option>)}</select></Field>
    </>
  );
}
