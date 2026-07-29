import type { PluginInput } from "@opencode-ai/plugin";

export type HeartbeatTrigger =
  | "event"
  | "idle"
  | "tool.execute.before"
  | "tool.execute.after"
  | "tool.running"
  | "stall"
  | "stall.recovery";

export type ChildStallAction = "report" | "abort-resume-parent";

/** Where heartbeat NDJSON lines are written. Default "file" (TUI-safe). */
export type HeartbeatOutput = "file" | "stdout" | "stderr" | "none";

export interface HeartbeatOptions {
  intervalMs?: number;
  includeDetails?: boolean;
  includeSessionID?: boolean;
  /** No-progress duration while busy before stall. Default 120_000. Min 1_000. */
  stallMs?: number;
  /**
   * Child (parentID set) stall behavior.
   * - "report": heartbeat only (default)
   * - "abort-resume-parent": abort child, soft-nudge parent to task(task_id=child)
   */
  childStallAction?: ChildStallAction;
  /** Max automatic recoveries per child session. Default 3. */
  maxStallRecoveries?: number;
  /** How long to wait for child idle after abort before nudging parent. Default min(stallMs, 30_000). */
  abortWaitMs?: number;
  /**
   * Per-tool stall budget (ms).
   * If a tool is in flight and mapped here, its budget is used instead of stallMs.
   * If multiple mapped tools are in flight, the minimum budget is used.
   * Set to null to unmap a default tool.
   */
  toolStallMsByTool?: Record<string, number | null | undefined>;
  /** Stall budget for bash when command classifies as quick (cat/ls/...). */
  bashQuickStallMs?: number;
  /** Parent nudge body template. */
  resumeMessageTemplate?: string;
  /**
   * Where to write heartbeat lines.
   * - "file" (default): append NDJSON to logFile — does not disturb TUI
   * - "stdout": original behavior for external watchdogs piping the process
   * - "stderr": write to stderr
   * - "none": disable emission
   */
  output?: HeartbeatOutput;
  /** Log path when output is "file". Default: ~/.local/state/opencode-keepalive/heartbeat.ndjson */
  logFile?: string;
}

export interface ResolvedOptions {
  intervalMs: number;
  includeDetails: boolean;
  includeSessionID: boolean;
  stallMs: number;
  childStallAction: ChildStallAction;
  maxStallRecoveries: number;
  abortWaitMs: number;
  toolStallMsByTool: Record<string, number>;
  bashQuickStallMs: number;
  resumeMessageTemplate: string;
  output: HeartbeatOutput;
  logFile: string;
}

export interface HeartbeatSignal {
  trigger: HeartbeatTrigger;
  eventType?: string;
  tool?: string;
  sessionID?: string;
  parentID?: string;
  stalledForMs?: number;
  recoveryAction?: ChildStallAction;
  recoveryAttempt?: number;
  error?: string;
}

export interface HeartbeatEnvelope {
  type: "heartbeat";
  properties: {
    source: "opencode-keepalive";
    timestamp: string;
    unixMs: number;
    trigger: HeartbeatTrigger;
    eventType?: string;
    tool?: string;
    sessionID?: string;
    parentID?: string;
    stalledForMs?: number;
    recoveryAction?: ChildStallAction;
    recoveryAttempt?: number;
    error?: string;
  };
}

export interface ActiveTool {
  tool: string;
  sessionID?: string;
  /** Raw tool args when available (bash.command etc.) */
  args?: unknown;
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

export interface SessionTrack {
  sessionID: string;
  parentID?: string;
  status: "idle" | "busy" | "retry";
  lastProgressAt: number;
  stallTimer: ReturnType<typeof setTimeout> | null;
  waitingForUser: boolean;
  recoveryCount: number;
  idleCallbacks: Array<() => void>;
}

export interface HeartbeatState {
  options: ResolvedOptions;
  runtime: HeartbeatRuntime;
  client?: PluginInput["client"];
  lastHeartbeatAt: number;
  flushTimer: ReturnType<typeof setTimeout> | null;
  keepaliveTimer: ReturnType<typeof setInterval> | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  pendingHeartbeat: HeartbeatEnvelope | null;
  awaitingDrain: boolean;
  activeTools: Map<string, ActiveTool>;
  lastRunningSignal: HeartbeatSignal | null;
  
  sessions: Map<string, SessionTrack>;
  recoveryInFlight: Set<string>;
  onStall?: (sessionID: string) => void;
}
