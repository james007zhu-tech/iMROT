import { describe, expect, it } from "vitest";
import { requestBody } from "./model-request";

const set = { model: "claude-opus-5-6", effort: "high" as string | null, thinking: "adaptive" as string | null, room: 16000, version: "2023-06-01" };

describe("how every request to the model is sent (朱总 2026-12-23: Opus 5.6, adaptive thinking, effort high)", () => {
  it("carries the model, adaptive thinking and the effort", () => {
    const b = requestBody({ max_tokens: 4000, system: "s", messages: [] }, "claude-opus-5-6", set);
    expect(b.model).toBe("claude-opus-5-6");
    expect(b.thinking).toEqual({ type: "adaptive" });
    expect(b.output_config).toEqual({ effort: "high" });
  });
  it("gives the thinking its own room on top of what the caller needs for the answer", () => {
    expect(requestBody({ max_tokens: 300 }, "m", set).max_tokens).toBe(16300);
    expect(requestBody({ max_tokens: 300 }, "m", { ...set, thinking: null }).max_tokens).toBe(300);
  });
  it("never sends what the model answers 400 to: sampling settings, a thinking budget, a forced tool call", () => {
    const b = requestBody({ max_tokens: 1, temperature: 0, top_p: 0.9, top_k: 5, thinking: { type: "enabled", budget_tokens: 2000 }, tool_choice: { type: "tool", name: "x" } }, "m", set);
    for (const k of ["temperature", "top_p", "top_k", "tool_choice"]) expect(k in b).toBe(false);
    expect(b.thinking).toEqual({ type: "adaptive" });
    expect(JSON.stringify(b)).not.toContain("budget_tokens");
    expect(requestBody({ tool_choice: { type: "any" } }, "m", set).tool_choice).toBeUndefined();
    expect(requestBody({ tool_choice: { type: "auto" } }, "m", set).tool_choice).toEqual({ type: "auto" });
  });
  it("leaves thinking and effort out when the environment says so (a model that does not know them)", () => {
    const b = requestBody({ max_tokens: 10 }, "older", { ...set, thinking: null, effort: null });
    expect("thinking" in b).toBe(false); expect("output_config" in b).toBe(false);
  });
});
