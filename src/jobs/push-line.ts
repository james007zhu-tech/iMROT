/** Drain the LINE outbox. Same shape as the BoC rate job: `npm run line:push`, or the app's minute timer (LINE_PUSH=off disables that). */
import { prisma } from "../lib/db";
import { pushLineOutbox } from "../server/line-push";

pushLineOutbox()
  .then((r) => console.log(r.stopped ? `LINE push stopped for the month after ${r.sent}` : r.skipped ? `LINE push skipped (${r.skipped})` : `LINE push sent ${r.sent}`))
  .catch((e) => { console.error((e as Error).message); process.exit(1); })
  .finally(() => prisma.$disconnect());
