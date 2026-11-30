import { redirect } from "next/navigation";
import { partHref, skuFromPath } from "@/lib/part-href";

/**
 * A part number with a slash in it (GEN-SKKR200/0.2-BVR — 31 of the 243 parts on 2026-11-30) used to open a page that
 * does not exist: the link was written with the slash as it stands and the address read as two levels (朱总 2026-11-30:
 * "点开 OBTH 进去到 item 后，显示 404"). Links now carry the number encoded (lib/part-href.ts); an address that still
 * arrives in the old form — a bookmark, a link in an old message, a proxy that decodes it — is put together again here.
 */
export default async function PartWithSlash({ params }: { params: Promise<{ sku: string; rest: string[] }> }) {
  const { sku, rest } = await params;
  redirect(partHref([sku, ...rest].map(skuFromPath).join("/")));
}
