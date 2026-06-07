export type HeartbeatTrigger =
  | "event"
  | "idle"
  | "tool.execute.before"
  | "tool.execute.after"
  | "tool.running";

export interface HeartbeatOptions {
  intervalMs?: number;
  includeDetails?: boolean;
  includeSessionID?: boolean;
}

export interface ResolvedOptions {
  intervalMs: number;
  includeDetails: boolean;
  includeSessionID: boolean;
}

export interface HeartbeatSignal {
  trigger: HeartbeatTrigger;
  eventType?: string;
  tool?: string;
  sessionID?: string;
}

export interface HeartbeatEnvelope {
  type: "heartbeat";
  properties: {
    source: "opencode-heartbeat";
    timestamp: string;
    unixMs: number;
    trigger: HeartbeatTrigger;
    eventType?: string;
    tool?: string;
    sessionID?: string;
  };
}

export interface ActiveTool {
  tool: string;
  sessionID?: string;
}

export interface HeartbeatRuntime {
  now: () => number;
  write: (line: string) => boolean;
  setTimeout: typeof globalThis.setTimeout;
  clearTimeout: typeof globalThis.clearTimeout;
  setInterval: typeof globalThis.setInterval;
  clearInterval: typeof globalThis.clearInterval;
  onceDrain: (callback: () => void) => void;
}

export interface HeartbeatState {
  options: ResolvedOptions;
  runtime: HeartbeatRuntime;
  lastHeartbeatAt: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  keepaliveTimer: ReturnType<typeof setInterval> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  pendingHeartbeat: HeartbeatEnvelope | null;
  awaitingDrain: boolean;
  activeTools: Map<string, ActiveTool>;
  lastRunningSignal: HeartbeatSignal | null;
}
