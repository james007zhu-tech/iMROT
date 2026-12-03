/**
 * Cuts the hard nameplates (fixtures/serial/*.jpg) into the enlargements the second look sends — with the app's own
 * code (src/server/serial-zoom.ts) — so the test set can be run where the image library is not installed.
 *   npx tsx scripts/dev/make-zoom-views.ts
 */
import fs from "node:fs";
import path from "node:path";
import { zoomViews } from "../../src/server/serial-zoom";

const DIR = path.join(__dirname, "fixtures", "serial");
(async () => {
  const cases = JSON.parse(fs.readFileSync(path.join(DIR, "cases.json"), "utf8")) as { id: string; file: string }[];
  fs.mkdirSync(path.join(DIR, "zoom"), { recursive: true });
  for (const c of cases) {
    const views = await zoomViews(fs.readFileSync(path.join(DIR, c.file)));
    views.forEach((b, i) => fs.writeFileSync(path.join(DIR, "zoom", `${c.id}-${i}.jpg`), b));
    console.log(c.id, views.length, "views", views.map((b) => Math.round(b.length / 1024) + "KB").join(" "));
  }
})();
