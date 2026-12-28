"use client";
import { useEffect, useState } from "react";

/**
 * 没有测试结果不能点「完成 → 待验收」(测试报告 P0-08). Watches the repair form and says what is still missing; the
 * finish button is greyed until one run test (上电 / 空载 / 带载) has a result and passed, and none failed.
 * The service checks the same rule again.
 */
export function FinishCheck({ formId, run, labels, video }: { formId: string; run: { key: string; name: string }[]; labels: { missing: string; failed: string; ready: string; needOne: string }; /** 最终测试视频 (朱总 2026-11-29): the link field that must be filled — unless a video file is already attached */ video?: { field: string; has: boolean; label: string; /** said instead when a video went up and still waits for its preview (rule 125) */ unchecked?: string } }) {
  const [state, setState] = useState<{ gap: "FAILED" | "NEEDS_TEST" | "NEEDS_VIDEO" | "VIDEO_UNCHECKED" | null; lacking: string[] }>({ gap: "NEEDS_TEST", lacking: [] });
  useEffect(() => {
    const form = document.getElementById(formId) as HTMLFormElement | null;
    if (!form) return;
    const val = (n: string) => ((form.elements.namedItem(n) as HTMLInputElement | null)?.value ?? "").trim();
    const check = () => {
      const all = Array.from(form.querySelectorAll<HTMLSelectElement>('select[name^="p_"]'));
      const failed = all.some((s) => s.value === "no");
      const done = run.filter((r) => val(`r_${r.key}`) && val(`p_${r.key}`) === "yes");
      // a video uploaded on this visit (its own field, or the form's media box) counts like one already kept
      const up = ["testVideoFiles", "media"].some((n) => { try { return (JSON.parse(val(n) || "[]") as { name?: string; url?: string }[]).some((x) => /\.(mp4|mov|m4v)$/i.test(x.name ?? "") || /\.(mp4|mov|m4v)$/i.test(x.url ?? "")); } catch { return false; } });
      const noVideo = !!video && !video.has && !up && !/^https?:\/\/[^\s/]+\.[^\s]+$/i.test(val(video.field));
      // 预览确认 (rule 125): a video that went up and was not yet looked at and confirmed is not the report's video
      let waiting = false; try { waiting = (JSON.parse(val("testVideoFilesPending") || "[]") as unknown[]).length > 0; } catch { /* none */ }
      const gap = failed ? "FAILED" : !done.length ? "NEEDS_TEST" : noVideo ? (waiting ? "VIDEO_UNCHECKED" : "NEEDS_VIDEO") : null;
      setState({ gap, lacking: gap === "NEEDS_TEST" ? run.filter((r) => !val(`r_${r.key}`)).map((r) => r.name) : [] });
      document.querySelectorAll<HTMLButtonElement>(`button[form="${formId}"]:not([name])`).forEach((b) => { b.disabled = !!gap; b.style.opacity = gap ? "0.45" : ""; b.style.cursor = gap ? "not-allowed" : ""; });
    };
    check();
    form.addEventListener("input", check); form.addEventListener("change", check);
    return () => { form.removeEventListener("input", check); form.removeEventListener("change", check); };
  }, [formId, run, video?.field, video?.has]);
  if (!state.gap) return <p className="rounded-lg border border-navy/20 bg-white px-3 py-2 text-[13px] text-navy">✓ {labels.ready}</p>;
  return <p className="rounded-lg border border-[#E6A23C] bg-[#FFF4E5] px-3 py-2 text-[13px] text-[#7A4A00]">{state.gap === "FAILED" ? labels.failed : state.gap === "VIDEO_UNCHECKED" ? video?.unchecked ?? video?.label : state.gap === "NEEDS_VIDEO" ? video?.label : `${labels.missing}${labels.needOne}${state.lacking.length ? `（${state.lacking.join(" / ")}）` : ""}`}</p>;
}
