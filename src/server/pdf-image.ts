/**
 * 分享图片 (朱总 2026-12-16 10:43: "分享的时候可以直接用 PDF 分享，也可以导出图片分享"): one page of a PDF as a PNG, so a
 * colleague can send a quotation to a customer's chat without screenshotting it. pdftoppm (poppler-utils, in the image).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";

const run = promisify(execFile);

export async function pdfPageImage(pdf: Uint8Array, page: number): Promise<{ png: Buffer; pages: number; page: number }> {
  const dir = await mkdtemp(path.join(tmpdir(), "pdfimg-"));
  try {
    const f = path.join(dir, "d.pdf");
    await writeFile(f, pdf);
    const { stdout } = await run("pdfinfo", [f], { timeout: 20_000 });
    const pages = Math.max(1, Number(/Pages:\s+(\d+)/.exec(stdout)?.[1] ?? 1));
    const p = Math.min(Math.max(1, Math.floor(page) || 1), pages);
    await run("pdftoppm", ["-png", "-r", "160", "-f", String(p), "-l", String(p), "-singlefile", f, path.join(dir, "p")], { timeout: 30_000 });
    return { png: await readFile(path.join(dir, "p.png")), pages, page: p };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** ?format=png&page=N on a document address: that page as an image; x-page-count tells how many there are. */
export async function pdfImageResponse(pdf: Uint8Array, req: Request, fileBase: string) {
  const u = new URL(req.url);
  const r = await pdfPageImage(pdf, Number(u.searchParams.get("page") ?? 1));
  const name = `${fileBase.replace(/\.pdf$/i, "")}${r.pages > 1 ? `_${r.page}` : ""}.png`;
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "");
  return new NextResponse(new Uint8Array(r.png), { headers: { "content-type": "image/png", "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`, "cache-control": "no-store", "x-page-count": String(r.pages), "access-control-expose-headers": "x-page-count" } });
}

export const wantsImage = (req: Request) => new URL(req.url).searchParams.get("format") === "png";
