"use client";
/**
 * A submit button that says what is happening while the form is on its way (reading papers takes ten seconds or more)
 * and does not take a second press. It comes back when the page answers — also when it answers with an error.
 */
import { useEffect, useRef, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";

export function PendingButton({ children, pending, className }: { children: React.ReactNode; pending: string; className?: string }) {
  const [busy, setBusy] = useState(false), ref = useRef<HTMLButtonElement>(null);
  const where = `${usePathname()}?${useSearchParams()}`;
  useEffect(() => { setBusy(false); }, [where]);
  useEffect(() => {
    const form = ref.current?.form;
    if (!form) return;
    const on = () => setBusy(true);
    form.addEventListener("submit", on);
    return () => form.removeEventListener("submit", on);
  }, []);
  return <button ref={ref} aria-busy={busy} onClick={(e) => { if (busy) e.preventDefault(); }} className={`${className ?? ""} ${busy ? "pointer-events-none opacity-60" : ""}`}>{busy ? pending : children}</button>;
}
