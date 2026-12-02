/** Files a customer hands in through the portal: pictures and PDFs only, a few at a time, kept like every other upload. */
import { saveUpload } from "@/lib/uploads";
import type { IntakeFile } from "@/server/intake";

const OK = /^(image\/(jpeg|png|webp|heic|heif)|application\/pdf)$/;
export async function takeFiles(form: FormData, field: string, prefix: string, max = 12): Promise<IntakeFile[]> {
  const out: IntakeFile[] = [];
  for (const f of form.getAll(field)) {
    if (!(f instanceof File) || !f.size) continue;
    if (!OK.test(f.type)) throw new Error(`FILE_TYPE_BAD:${f.name.slice(0, 60)}`);
    if (f.size > 15 * 1024 * 1024) throw new Error(`FILE_TOO_BIG:${f.name.slice(0, 60)}`);
    if (out.length >= max) throw new Error(`FILE_TOO_MANY:${max}`);
    const saved = await saveUpload(f, prefix);
    out.push({ name: f.name, url: saved.url, mediaType: f.type, bytes: Buffer.from(await f.arrayBuffer()) });
  }
  return out;
}
