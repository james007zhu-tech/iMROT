/** How every request to the model is sent — see the note above `callClaude` in src/server/ai.ts. Pure: no network, no database. */
export const DEFAULT_MODEL = "claude-opus-5-6";
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
export function modelSettings() {
  const effort = (process.env.ANTHROPIC_EFFORT ?? "high").trim().toLowerCase();
  const room = Number(process.env.ANTHROPIC_THINKING_ROOM ?? 16000);
  return {
    model: process.env.ANTHROPIC_MODEL?.trim() || DEFAULT_MODEL,
    effort: EFFORTS.includes(effort) ? effort : effort === "omit" ? null : "high",
    thinking: (process.env.ANTHROPIC_THINKING ?? "adaptive").trim().toLowerCase() === "omit" ? null : "adaptive",
    room: Number.isFinite(room) && room >= 0 ? Math.round(room) : 16000,
    version: process.env.ANTHROPIC_VERSION?.trim() || "2023-06-01",
  };
}
/** The request as it is sent: the caller's body with the model, thinking, effort and the room for thinking. Pure — tested. */
export function requestBody(body: Record<string, unknown>, model: string, set = modelSettings()): Record<string, unknown> {
  const { temperature: _t, top_p: _p, top_k: _k, tool_choice, thinking: _th, ...rest } = body as Record<string, unknown> & { tool_choice?: { type?: string } };
  const out: Record<string, unknown> = { ...rest, model };
  if (tool_choice && (tool_choice.type === "auto" || tool_choice.type === "none")) out.tool_choice = tool_choice; // a forced call is never sent
  if (set.thinking) out.thinking = { type: "adaptive" };
  if (set.effort) out.output_config = { ...((rest.output_config as Record<string, unknown> | undefined) ?? {}), effort: set.effort };
  if (typeof rest.max_tokens === "number" && set.thinking) out.max_tokens = rest.max_tokens + set.room;
  return out;
}

