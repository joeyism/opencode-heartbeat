import type { HeartbeatOptions, ResolvedOptions } from "./types.js";

export const DEFAULT_OPTIONS: ResolvedOptions = {
  intervalMs: 10_000,
  includeDetails: true,
  includeSessionID: true,
};

export function resolveOptions(options?: HeartbeatOptions): ResolvedOptions {
  return {
    intervalMs: normalizeIntervalMs(options?.intervalMs),
    includeDetails: options?.includeDetails ?? DEFAULT_OPTIONS.includeDetails,
    includeSessionID: options?.includeSessionID ?? DEFAULT_OPTIONS.includeSessionID,
  };
}

function normalizeIntervalMs(intervalMs?: number): number {
  if (intervalMs === undefined || !Number.isFinite(intervalMs)) {
    return DEFAULT_OPTIONS.intervalMs;
  }

  return Math.max(1_000, Math.floor(intervalMs));
}
