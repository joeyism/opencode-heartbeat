import type {
  ActiveTool,
  HeartbeatEnvelope,
  HeartbeatSignal,
  HeartbeatState,
} from "./types.js";

export function createHeartbeat(signal: HeartbeatSignal, state: HeartbeatState): HeartbeatEnvelope {
  const unixMs = state.runtime.now();

  const properties: HeartbeatEnvelope["properties"] = {
    source: "opencode-heartbeat",
    timestamp: new Date(unixMs).toISOString(),
    unixMs,
    trigger: signal.trigger,
  };

  if (state.options.includeDetails) {
    if (signal.eventType) {
      properties.eventType = signal.eventType;
    }

    if (signal.tool) {
      properties.tool = signal.tool;
    }
  }

  if (state.options.includeSessionID && signal.sessionID) {
    properties.sessionID = signal.sessionID;
  }

  return {
    type: "heartbeat",
    properties,
  };
}

export function requestHeartbeat(state: HeartbeatState, signal: HeartbeatSignal): void {
  const heartbeat = createHeartbeat(signal, state);
  const now = state.runtime.now();

  if (state.lastHeartbeatAt === 0 || now - state.lastHeartbeatAt >= state.options.intervalMs) {
    clearFlushTimer(state);
    state.pendingHeartbeat = null;
    writeHeartbeat(state, heartbeat);
    return;
  }

  state.pendingHeartbeat = heartbeat;
  scheduleFlush(state, state.options.intervalMs - (now - state.lastHeartbeatAt));
}

export function startToolHeartbeat(
  state: HeartbeatState,
  input: { tool: string; sessionID?: string; callID?: string }
): void {
  const key = getCallKey(input);
  const activeTool: ActiveTool = {
    tool: input.tool,
    sessionID: input.sessionID,
  };

  state.activeTools.set(key, activeTool);
  state.lastRunningSignal = {
    trigger: "tool.running",
    tool: input.tool,
    sessionID: input.sessionID,
  };

  ensureKeepaliveTimer(state);

  requestHeartbeat(state, {
    trigger: "tool.execute.before",
    tool: input.tool,
    sessionID: input.sessionID,
  });
}

export function finishToolHeartbeat(
  state: HeartbeatState,
  input: { tool: string; sessionID?: string; callID?: string }
): void {
  const key = getCallKey(input);
  state.activeTools.delete(key);

  if (state.activeTools.size === 0) {
    stopKeepaliveTimer(state);
    state.lastRunningSignal = null;
  } else {
    const latest = Array.from(state.activeTools.values()).at(-1)!;
    state.lastRunningSignal = {
      trigger: "tool.running",
      tool: latest.tool,
      sessionID: latest.sessionID,
    };
  }

  requestHeartbeat(state, {
    trigger: "tool.execute.after",
    tool: input.tool,
    sessionID: input.sessionID,
  });
}

export function flushPendingHeartbeat(state: HeartbeatState): void {
  if (!state.pendingHeartbeat || state.awaitingDrain) {
    return;
  }

  const heartbeat = state.pendingHeartbeat;
  state.pendingHeartbeat = null;
  writeHeartbeat(state, heartbeat);
}

export function writeHeartbeat(state: HeartbeatState, heartbeat: HeartbeatEnvelope): boolean {
  if (state.awaitingDrain) {
    state.pendingHeartbeat = heartbeat;
    return false;
  }

  try {
    const accepted = state.runtime.write(`${JSON.stringify(heartbeat)}\n`);
    state.lastHeartbeatAt = heartbeat.properties.unixMs;
    
    resetIdleHeartbeat(state);

    if (!accepted) {
      state.awaitingDrain = true;
      state.runtime.onceDrain(() => {
        state.awaitingDrain = false;
        flushPendingHeartbeat(state);
      });
    }

    return true;
  } catch {
    return false;
  }
}

function ensureKeepaliveTimer(state: HeartbeatState): void {
  if (state.keepaliveTimer) {
    return;
  }

  state.keepaliveTimer = state.runtime.setInterval(() => {
    if (!state.lastRunningSignal) {
      return;
    }

    requestHeartbeat(state, state.lastRunningSignal);
  }, state.options.intervalMs);
}

function stopKeepaliveTimer(state: HeartbeatState): void {
  if (!state.keepaliveTimer) {
    return;
  }

  state.runtime.clearInterval(state.keepaliveTimer);
  state.keepaliveTimer = null;
}

function scheduleFlush(state: HeartbeatState, delayMs: number): void {
  if (state.flushTimer) {
    return;
  }

  state.flushTimer = state.runtime.setTimeout(() => {
    state.flushTimer = null;
    flushPendingHeartbeat(state);
  }, delayMs);
}

function clearFlushTimer(state: HeartbeatState): void {
  if (!state.flushTimer) {
    return;
  }

  state.runtime.clearTimeout(state.flushTimer);
  state.flushTimer = null;
}

export function stopIdleHeartbeat(state: HeartbeatState): void {
  if (state.idleTimer) {
    state.runtime.clearTimeout(state.idleTimer);
    state.idleTimer = null;
  }
}

export function startIdleHeartbeat(state: HeartbeatState): void {
  scheduleIdleHeartbeat(state, state.options.intervalMs);
}

function scheduleIdleHeartbeat(state: HeartbeatState, delayMs: number): void {
  if (state.idleTimer) {
    return;
  }

  state.idleTimer = state.runtime.setTimeout(() => {
    state.idleTimer = null;
    handleIdleHeartbeat(state);
  }, delayMs);
}

function resetIdleHeartbeat(state: HeartbeatState): void {
  stopIdleHeartbeat(state);
  scheduleIdleHeartbeat(state, state.options.intervalMs);
}

function handleIdleHeartbeat(state: HeartbeatState): void {
  if (
    state.activeTools.size > 0 ||
    state.pendingHeartbeat ||
    state.flushTimer ||
    state.awaitingDrain
  ) {
    scheduleIdleHeartbeat(state, state.options.intervalMs);
    return;
  }

  try {
    const heartbeat = createHeartbeat({ trigger: "idle" }, state);
    writeHeartbeat(state, heartbeat);
  } catch {
    // If it throws, we just try again later
  }

  // Ensure it's scheduled for next time in case writeHeartbeat failed or threw
  scheduleIdleHeartbeat(state, state.options.intervalMs);
}

function getCallKey(input: { tool: string; sessionID?: string; callID?: string }): string {
  if (input.callID) {
    return input.callID;
  }

  return `${input.tool}:${input.sessionID ?? "unknown"}`;
}
