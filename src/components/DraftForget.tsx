"use client";
/** 丢掉 an unsaved form from the drafts box: this browser's own copy goes with the server's, or the form would offer it again. */
export function DraftForget({ draftKey, label }: { draftKey: string; label: string }) {
  return <button onClick={() => { try { localStorage.removeItem(draftKey); } catch { /* storage off */ } }} className="min-h-10 whitespace-nowrap rounded-lg border border-navy/30 bg-white px-3 text-sm text-navy/80 hover:bg-tint">{label}</button>;
}
