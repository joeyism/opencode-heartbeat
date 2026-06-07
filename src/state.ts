import type { HeartbeatRuntime, HeartbeatState, ResolvedOptions } from "./types.js";

function createRuntime(): HeartbeatRuntime {
  return {
    now: () => Date.now(),
    write: (line: string) => process.stdout.write(line),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    setInterval: globalThis.setInterval.bind(globalThis),
    clearInterval: globalThis.clearInterval.bind(globalThis),
    onceDrain: (callback: () => void) => {
      process.stdout.once("drain", callback);
    },
  };
}

export function createState(
  options: ResolvedOptions,
  runtimeOverrides: Partial<HeartbeatRuntime> = {}
): HeartbeatState {
  return {
    options,
    runtime: {
      ...createRuntime(),
      ...runtimeOverrides,
    },
    lastHeartbeatAt: 0,
    flushTimer: null,
    keepaliveTimer: null,
    idleTimer: null,
    pendingHeartbeat: null,
    awaitingDrain: false,
    activeTools: new Map(),
    lastRunningSignal: null,
  };
}
