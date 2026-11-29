import { Card } from "./ui";

/** What is attached to an issued report, shown on its form (photos as thumbnails, other files by name). */
export function ReportFiles({ files, title }: { files: { name?: string; url: string }[]; title: string }) {
  if (!files.length) return null;
  const img = (u: string) => /\.(jpe?g|png|webp|gif)$/i.test(u);
  return (
    <Card title={`${title} · ${files.length}`}>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-6">
        {files.map((f) => <a key={f.url} href={f.url} target="_blank" rel="noreferrer" className="block overflow-hidden rounded-lg border bg-white text-xs text-blue hover:underline">
          {img(f.url) ? /* eslint-disable-next-line @next/next/no-img-element */ <img src={f.url} alt={f.name ?? ""} loading="lazy" className="h-28 w-full object-cover" /> : <span className="block truncate px-2 py-3">{f.name ?? f.url.split("/").pop()}</span>}
        </a>)}
      </div>
    </Card>
  );
}
