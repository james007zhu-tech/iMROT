"use client";
import { useEffect } from "react";
import { usePathname, useSearchParams } from "next/navigation";

/** 踩出来的路 (朱总 2026-12-19): tells the server which page was opened — its address only; the server keeps the page's shape. */
export function PathTrack() {
  const path = usePathname(), q = useSearchParams();
  useEffect(() => {
    const url = `${path}${q?.toString() ? `?${q}` : ""}`;
    try { if (!navigator.sendBeacon?.("/api/usage", url)) void fetch("/api/usage", { method: "POST", body: url, keepalive: true }); } catch { /* counting must never get in the way */ }
  }, [path, q]);
  return null;
}
