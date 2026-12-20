import { NextResponse } from "next/server";
import { agentFromRequest, agentKeyIn } from "@/server/agent-keys";

/**
 * GET /api/agent/v1 — the door itself (朱总 2026-12-20: a bot with a good key could not find where the key works).
 * Without a key: how to call, nothing else. With a key: the same, and whether the key is accepted — so a bot can
 * check its key and learn the three calls in one request. No key, name or data is ever in this answer.
 */
export async function GET(req: Request) {
  const how = {
    api: "/api/agent/v1",
    auth: "Authorization: Bearer <work key> (dk_…). The key is made for one 硅基员工 by the MD on that employee's page and shown once.",
    calls: [
      { method: "GET", path: "/api/agent/v1/me", what: "who the key stands for (code, name, role)" },
      { method: "GET", path: "/api/agent/v1/tools", what: "what you can call: look-ups (kind read) and actions (kind action); needsPerson = a colleague does it (only the tax invoice)" },
      { method: "POST", path: "/api/agent/v1/tools/<name>", what: "run one tool; body = the tool's JSON input (empty body = no input)" },
      { method: "GET", path: "/api/agent/v1/documents/<number>?format=pdf|docx", what: "the official paper of a numbered document (QTTH, INTH, RPTH, DNTH, IVTH, TITH …) as a file, rendered now, with its file name — only papers your role may print, of your own customers" },
      { method: "POST", path: "/api/agent/v1/files", what: "upload one file (photo, PO, signed paper): the body is the file itself, its name in the header x-file-name (URI-encoded); answers {name, url} — put that pair in a tool's files field" },
    ],
    notes: ["There is no login call and no password: every request carries the key.", "The pages' own routes (/api/service-orders and the like) are for a person's browser session and answer 401 to a key.", "Errors: AGENT_KEY_MISSING (no key in the request), AGENT_KEY_UNKNOWN (wrong, replaced or ended key — ask the MD for a new one), AGENT_PAUSED / AGENT_KEY_INACTIVE (the employee file is paused or off), AGENT_TOO_FAST (over 120 calls a minute), AGENT_NEEDS_PERSON (a colleague must do this step)."],
  };
  if (!agentKeyIn(req.headers)) return NextResponse.json({ ...how, key: "none sent" });
  const a = await agentFromRequest(req);
  return "error" in a ? NextResponse.json({ ...how, key: "refused", error: a.error }, { status: a.status }) : NextResponse.json({ ...how, key: "accepted", me: { code: a.who.code, role: a.who.role } });
}
