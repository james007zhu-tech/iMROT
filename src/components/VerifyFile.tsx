"use client";
/**
 * 验真 (朱总 2026-12-12 "跟一个数字签名一样"): the reader drops the PDF they hold; its SHA-256 fingerprint is worked out
 * in their own browser — the file goes nowhere — and compared with the fingerprint of the version we sealed.
 */
import { useState } from "react";

export function VerifyFile({ sha256, labels }: { sha256: string; labels: { pick: string; same: string; differs: string; hint: string } }) {
  const [state, setState] = useState<"" | "same" | "differs">("");
  const check = async (f: File | undefined) => {
    if (!f) return;
    const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await f.arrayBuffer()))].map((b) => b.toString(16).padStart(2, "0")).join("");
    setState(hash === sha256 ? "same" : "differs");
  };
  return (
    <div className="mt-4 rounded-lg border border-navy/15 bg-white p-4">
      <p className="text-sm text-navy/80">{labels.hint}</p>
      <label className="mt-3 inline-flex min-h-10 cursor-pointer items-center rounded-lg border border-navy/45 bg-white px-4 text-sm font-semibold text-navy hover:bg-tint">{labels.pick}<input type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => { void check(e.target.files?.[0]); e.target.value = ""; }} /></label>
      {state === "same" ? <p data-verify-file="same" className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm font-semibold text-green-800">{labels.same}</p> : null}
      {state === "differs" ? <p data-verify-file="differs" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm font-semibold text-red-800">{labels.differs}</p> : null}
    </div>
  );
}
