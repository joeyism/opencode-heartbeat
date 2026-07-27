import { describe, it, expect } from "vitest";
import { resolveOptions, DEFAULT_OPTIONS, DEFAULT_TOOL_STALL_MS_BY_TOOL } from "../src/config.js";

describe("config.ts", () => {
  it("returns defaults when no options provided", () => {
    const o = resolveOptions();
    expect(o.intervalMs).toBe(DEFAULT_OPTIONS.intervalMs);
    expect(o.stallMs).toBe(DEFAULT_OPTIONS.stallMs);
    expect(o.toolStallMsByTool).toEqual(DEFAULT_TOOL_STALL_MS_BY_TOOL);
  });

  it("A1: default map includes glob/grep/read", () => {
    const o = resolveOptions();
    expect(o.toolStallMsByTool.glob).toBe(60_000);
    expect(o.toolStallMsByTool.grep).toBe(60_000);
    expect(o.toolStallMsByTool.read).toBe(60_000);
    expect(o.toolStallMsByTool.list).toBe(60_000);
    expect((o.toolStallMsByTool as any).bash).toBeUndefined();
  });

  it("A2: user partial merge overrides one key", () => {
    const o = resolveOptions({ toolStallMsByTool: { grep: 30_000 } });
    expect(o.toolStallMsByTool.grep).toBe(30_000);
    expect(o.toolStallMsByTool.glob).toBe(60_000);
  });

  it("A3: normalizes tool key case", () => {
    const o = resolveOptions({ toolStallMsByTool: { Glob: 15_000 } as any });
    expect(o.toolStallMsByTool.glob).toBe(15_000);
    expect((o.toolStallMsByTool as any).Glob).toBeUndefined();
  });

  it("A4: null unmaps default tool", () => {
    const o = resolveOptions({ toolStallMsByTool: { glob: null } });
    expect(o.toolStallMsByTool.glob).toBeUndefined();
    expect(o.toolStallMsByTool.grep).toBe(60_000);
  });

  it("A5: clamps per-tool ms to min 1000", () => {
    expect(resolveOptions({ toolStallMsByTool: { glob: 50 } }).toolStallMsByTool.glob).toBe(1000);
  });

  it("A6: bash mapped 600s + defaults", () => {
    const o = resolveOptions({ toolStallMsByTool: { bash: 600_000 } });
    expect(o.toolStallMsByTool.bash).toBe(600_000);
    expect(o.toolStallMsByTool.glob).toBe(60_000);
  });

  it("A7: invalid non-object map -> ignored -> defaults", () => {
    const o = resolveOptions({ toolStallMsByTool: "not-an-object" } as any);
    expect(o.toolStallMsByTool).toEqual(DEFAULT_TOOL_STALL_MS_BY_TOOL);
  });

  it("A8: childStallAction: 'abort-resume-parent' is preserved", () => {
    const o = resolveOptions({ childStallAction: "abort-resume-parent" });
    expect(o.childStallAction).toBe("abort-resume-parent");
  });

  it("returns defaults when undefined passed", () => {
    expect(resolveOptions(undefined)).toEqual(DEFAULT_OPTIONS);
  });

  it("clamps intervalMs < 1000 to 1000", () => {
    expect(resolveOptions({ intervalMs: 500 }).intervalMs).toBe(1000);
    expect(resolveOptions({ intervalMs: -10 }).intervalMs).toBe(1000);
    expect(resolveOptions({ intervalMs: 0 }).intervalMs).toBe(1000);
  });

  it("accepts valid intervalMs >= 1000", () => {
    expect(resolveOptions({ intervalMs: 1000 }).intervalMs).toBe(1000);
    expect(resolveOptions({ intervalMs: 5000 }).intervalMs).toBe(5000);
  });

  it("handles NaN and Infinity -> falls back to default", () => {
    expect(resolveOptions({ intervalMs: NaN }).intervalMs).toBe(DEFAULT_OPTIONS.intervalMs);
    expect(resolveOptions({ intervalMs: Infinity }).intervalMs).toBe(DEFAULT_OPTIONS.intervalMs);
    expect(resolveOptions({ intervalMs: -Infinity }).intervalMs).toBe(DEFAULT_OPTIONS.intervalMs);
  });

  it("respects includeDetails: false", () => {
    expect(resolveOptions({ includeDetails: false }).includeDetails).toBe(false);
  });

  it("respects includeSessionID: false", () => {
    expect(resolveOptions({ includeSessionID: false }).includeSessionID).toBe(false);
  });

  it("returns default stall options when not provided", () => {
    const options = resolveOptions({});
    expect(options.stallMs).toBe(120_000);
    expect(options.childStallAction).toBe("report");
    expect(options.maxStallRecoveries).toBe(3);
  });

  it("clamps stallMs < 1000 to 1000", () => {
    expect(resolveOptions({ stallMs: 500 } as any).stallMs).toBe(1000);
  });

  it("handles invalid childStallAction -> falls back to default", () => {
    expect(resolveOptions({ childStallAction: "invalid" } as any).childStallAction).toBe("report");
  });

  it("accepts valid childStallAction", () => {
    expect(resolveOptions({ childStallAction: "abort-resume-parent" } as any).childStallAction).toBe("abort-resume-parent");
  });

  it("clamps maxStallRecoveries < 0 to 0", () => {
    expect(resolveOptions({ maxStallRecoveries: -1 } as any).maxStallRecoveries).toBe(0);
  });

  it("output defaults to file", () => {
    expect(resolveOptions().output).toBe("file");
    expect(resolveOptions().logFile.length).toBeGreaterThan(0);
  });

  it("accepts output destinations", () => {
    expect(resolveOptions({ output: "stdout" }).output).toBe("stdout");
    expect(resolveOptions({ output: "stderr" }).output).toBe("stderr");
    expect(resolveOptions({ output: "none" }).output).toBe("none");
    expect(resolveOptions({ output: "file" }).output).toBe("file");
  });

  it("invalid output falls back to file", () => {
    expect(resolveOptions({ output: "nope" } as any).output).toBe("file");
  });

  it("expands ~ in logFile", () => {
    const resolved = resolveOptions({ logFile: "~/hb-test.ndjson" });
    expect(resolved.logFile.includes("~")).toBe(false);
    expect(resolved.logFile.endsWith("hb-test.ndjson")).toBe(true);
  });
});
