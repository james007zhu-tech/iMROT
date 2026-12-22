import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

/**
 * 2026-12-22: `await import("@/lib/uploads")` inside the agent tools made the server's build walk the upload directory
 * (35,000 files) and die of memory; production fell back to `next dev` for an hour. The file store is loaded with an
 * ordinary import at the top of a file, or not at all — what only needs to tell a photo from a paper uses lib/media-kind.
 * The one place that had it before that day and builds is listed; nothing new may join it.
 */
const ALLOWED = new Set(["src/app/(app)/service-orders/[no]/actions.ts"]);
const walk = (d: string): string[] => readdirSync(d).flatMap((n) => { const p = path.join(d, n); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) && !/\.test\.tsx?$/.test(n) ? [p] : []; });

describe("the file store is never loaded on demand", () => {
  it("no new `import(\"@/lib/uploads\")`", () => {
    const hits = walk("src").filter((f) => /import\(\s*["']@\/lib\/uploads["']\s*\)/.test(readFileSync(f, "utf8"))).map((f) => f.split(path.sep).join("/"));
    expect(hits.filter((f) => !ALLOWED.has(f))).toEqual([]);
  });
});
