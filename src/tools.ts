import type { ActiveTool, HeartbeatState } from "./types.js";

/**
 * Normalizes a tool name for lookup in the stall budget map.
 */
export function normalizeToolName(tool: string): string {
  return tool.trim().toLowerCase();
}

/**
 * Returns all active tools for a specific session.
 */
export function activeToolsForSession(state: HeartbeatState, sessionID: string): ActiveTool[] {
  return [...state.activeTools.values()].filter((t) => t.sessionID === sessionID);
}

/**
 * Returns the stall budget (ms) for a busy session, or null if stall
 * should not arm purely from tool silence (unmapped tools in flight).
 */
export function effectiveStallBudget(state: HeartbeatState, sessionID: string): number | null {
  const active = activeToolsForSession(state, sessionID);
  if (active.length === 0) {
    return state.options.stallMs; // stream / model silence
  }

  const mapped: number[] = [];
  for (const t of active) {
    const ms = state.options.toolStallMsByTool[normalizeToolName(t.tool)];
    if (ms !== undefined) {
      mapped.push(ms);
    }
  }

  if (mapped.length > 0) {
    // Strictest fuse among mapped active tools (glob+grep both hung → min)
    return Math.min(...mapped);
  }

  // Only unmapped tools in flight (e.g. bash npm install):
  // do NOT stall on tool silence alone — wait for after/stream progress
  // or worker wall timeout outside this plugin.
  return null;
}
