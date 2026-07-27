import { describe, it, expect } from "vitest";
import { createPluginHarness } from "./helpers/plugin-harness.js";

describe("tool stall integration", () => {
  function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  it("C5/D3: hung bash (unmapped) does NOT stall on tool silence", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 400,
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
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

    // 2. Start an unmapped tool (bash)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );

    // 3. Wait longer than stallMs
    await wait(1000);

    // 4. Verify no stall triggered
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(false);
  }, 5000);

  it("G2: finishing a tool rearms stall watch with the stream budget (stallMs)", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 1000,
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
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

    // 2. Start and finish an unmapped tool (bash)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );
    await wait(200);
    await hooks["tool.execute.after"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );

    // 3. Wait for stallMs (from the finish time)
    await wait(800);
    expect(client.calls.some((c) => c.op === "abort")).toBe(false);

    await wait(500);
    // 4. Verify stall triggered after stallMs
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
  }, 5000);

  it("Mixed tools: glob (mapped) + bash (unmapped) -> glob budget still triggers stall", async () => {
    const { hooks, client, parseLines } = createPluginHarness({
      options: {
        output: "none",
        intervalMs: 100,
        stallMs: 3000,
        toolStallMsByTool: { glob: 1000 },
        childStallAction: "abort-resume-parent",
      },
    });

    // 1. Create a child session and set to busy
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

    // 2. Start bash (unmapped) then glob (mapped)
    await hooks["tool.execute.before"](
      { tool: "bash", sessionID: "child", callID: "1" },
      {}
    );
    await wait(100);
    await hooks["tool.execute.before"](
      { tool: "glob", sessionID: "child", callID: "2" },
      {}
    );

    // 3. Wait for glob budget (1000ms)
    await wait(1200);

    // 4. Verify stall triggered
    expect(client.calls.some((c) => c.op === "abort" && c.id === "child")).toBe(true);
    expect(parseLines().some((p) => p.properties.trigger === "stall")).toBe(true);
  }, 5000);
});
