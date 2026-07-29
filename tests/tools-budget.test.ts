import { describe, it, expect } from "vitest";
import { createState } from "../src/state.js";
import { resolveOptions } from "../src/config.js";
import { effectiveStallBudget, activeToolsForSession } from "../src/tools.js";
import { startToolHeartbeat, finishToolHeartbeat } from "../src/heartbeat.js";

function stateWith(opts = {}) {
  return createState(resolveOptions({ output: "none", stallMs: 120_000, ...opts }), {
    write: () => true,
  });
}

describe("effectiveStallBudget", () => {
  it("B1: no active tools -> stallMs", () => {
    const state = stateWith({ stallMs: 50_000 });
    expect(effectiveStallBudget(state, "s")).toBe(50_000);
  });

  it("B2: active glob only -> map[glob]", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
    expect(effectiveStallBudget(state, "s")).toBe(60_000);
  });

  it("B3: bash only -> null", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "1" });
    expect(effectiveStallBudget(state, "s")).toBeNull();
  });

  it("B4: active glob + grep (60s, 30s) -> 30_000 (min)", () => {
    const state = stateWith({
      toolStallMsByTool: { glob: 60_000, grep: 30_000 },
    });
    startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
    startToolHeartbeat(state, { tool: "grep", sessionID: "s", callID: "2" });
    expect(effectiveStallBudget(state, "s")).toBe(30_000);
  });

  it("B5: glob+bash -> glob budget", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
    startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "2" });
    expect(effectiveStallBudget(state, "s")).toBe(60_000);
  });

  it("B6: active bash + edit unmapped -> null", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "1" });
    startToolHeartbeat(state, { tool: "edit", sessionID: "s", callID: "2" });
    expect(effectiveStallBudget(state, "s")).toBeNull();
  });

  it("B7: after glob finishes, only bash left -> null", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
    startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "2" });
    expect(effectiveStallBudget(state, "s")).toBe(60_000);

    finishToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "1" });
    expect(effectiveStallBudget(state, "s")).toBeNull();
  });

  it("B8: tool name Grep normalizes -> mapped", () => {
    const state = stateWith({
      toolStallMsByTool: { grep: 30_000 },
    });
    startToolHeartbeat(state, { tool: "Grep", sessionID: "s", callID: "1" });
    expect(effectiveStallBudget(state, "s")).toBe(30_000);
  });

  it("B9: bash cat → bashQuickStallMs", () => {
    const state = stateWith({ bashQuickStallMs: 45_000 });
    startToolHeartbeat(state, {
      tool: "bash",
      sessionID: "s",
      callID: "1",
      args: { command: "cat /tmp/tsc-domain.out" },
    });
    expect(effectiveStallBudget(state, "s")).toBe(45_000);
  });

  it("B10: bash npm install → null (long)", () => {
    const state = stateWith();
    startToolHeartbeat(state, {
      tool: "bash",
      sessionID: "s",
      callID: "1",
      args: { command: "npm install" },
    });
    expect(effectiveStallBudget(state, "s")).toBeNull();
  });

  it("B11: bash without args → null (unknown, safe)", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "bash", sessionID: "s", callID: "1" });
    expect(effectiveStallBudget(state, "s")).toBeNull();
  });

  it("B12: bash cat + glob → min(quick, glob)", () => {
    const state = stateWith({
      bashQuickStallMs: 30_000,
      toolStallMsByTool: { glob: 60_000 },
    });
    startToolHeartbeat(state, {
      tool: "bash",
      sessionID: "s",
      callID: "1",
      args: { command: "cat x" },
    });
    startToolHeartbeat(state, { tool: "glob", sessionID: "s", callID: "2" });
    expect(effectiveStallBudget(state, "s")).toBe(30_000);
  });
});

describe("activeToolsForSession", () => {
  it("filters active tools by sessionID", () => {
    const state = stateWith();
    startToolHeartbeat(state, { tool: "glob", sessionID: "s1", callID: "1" });
    startToolHeartbeat(state, { tool: "grep", sessionID: "s2", callID: "2" });
    startToolHeartbeat(state, { tool: "read", sessionID: "s1", callID: "3" });

    const s1Tools = activeToolsForSession(state, "s1");
    expect(s1Tools).toHaveLength(2);
    expect(s1Tools.map((t) => t.tool)).toContain("glob");
    expect(s1Tools.map((t) => t.tool)).toContain("read");

    const s2Tools = activeToolsForSession(state, "s2");
    expect(s2Tools).toHaveLength(1);
    expect(s2Tools[0].tool).toBe("grep");
  });
});
