import { describe, it, expect } from "vitest";
import { resolveOptions, DEFAULT_OPTIONS } from "../src/config.js";

describe("config.ts", () => {
  it("returns defaults when no options provided", () => {
    expect(resolveOptions()).toEqual(DEFAULT_OPTIONS);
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
});
