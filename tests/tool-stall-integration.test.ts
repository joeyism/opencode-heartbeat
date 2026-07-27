import { describe, it, expect } from "vitest";
import { createPluginHarness } from "./helpers/plugin-harness.js";

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("C1: Keepalive must not mask stall", () => {
  it("busy child + glob before; wait past budget; expect stall and abort despite keepalive", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 1000,
        stallMs: 2500,
        toolStallMsByTool: { glob: 2500 },
        childStallAction: "abort-resume-parent",
        abortWaitMs: 30,
      },
    });

    // 1. Setup busy child session
    await hooks.event({
      event: {
        type: "session.created",
        properties: { info: { id: "child", parentID: "parent" } },
      },
    });
    await hooks.event({
      event: {
        type: "session.status",
        properties: { sessionID: "child", status: { type: "busy" } },
      },
    });

    // 2. Start glob tool
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "call-1" },
      {}
    );

    // 3. Wait past budget (2500ms). Keepalive fires every 1000ms.
    // If keepalive calls noteProgress, it will never stall.
    await wait(4000);

    const heartbeats = parseLines();
    const stallHeartbeat = heartbeats.find((p) => p.properties.trigger === "stall");
    const runningHeartbeats = heartbeats.filter((p) => p.properties.trigger === "tool.running");

    expect(runningHeartbeats.length).toBeGreaterThanOrEqual(1);
    expect(stallHeartbeat).toBeDefined();
    expect(stallHeartbeat.properties.sessionID).toBe("child");

    // Verify abort was called
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
  }, 5000);
});
