# OpenCode Heartbeat Plugin

OpenCode plugin that emits heartbeat JSON lines to stdout for external watchdogs.

## Installation

```bash
npm install opencode-heartbeat
```

## Features

- Emits continuous JSON telemetry (`heartbeat`) to a log file by default (TUI-safe).
- Perfect for external watchdogs, dashboards, or process managers (like Harbor).
- Tracks tool execution states (`before`, `after`, `running`, `idle`).
- Maintains keep-alive signals for long-running bash commands.
- **Stall Detection**: Automatically detects when a session (agent or subagent) is busy but makes no progress for a configurable duration.
- **Subagent Recovery**: Opt-in automatic abort and soft-resume for stalled subagents.

## Usage

This is a plugin for [OpenCode](https://github.com/opencode-ai). 

You can easily enable this plugin globally by adding it to your `opencode.json` (or `opencode.jsonc`) configuration file under the `plugins` array.

```json
{
  "plugins": [
    ["opencode-heartbeat", {
      "stallMs": 120000,
      "childStallAction": "abort-resume-parent"
    }]
  ]
}
```

### Configuration Options

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `intervalMs` | `number` | `10000` | Minimum interval between standard heartbeats (ms). |
| `includeDetails` | `boolean` | `true` | Include event types, tool names, and stall details. |
| `includeSessionID` | `boolean` | `true` | Include session IDs in heartbeats. |
| `stallMs` | `number` | `120000` | Duration of no-progress while busy before triggering a stall (ms). Min 1000. |
| `childStallAction` | `string` | `"report"` | Action for stalled child sessions: `"report"` or `"abort-resume-parent"`. |
| `maxStallRecoveries` | `number` | `3` | Max automatic recovery attempts per child session. |
| `abortWaitMs` | `number` | `30000` | How long to wait for child idle after abort before nudging parent (ms). |
| `output` | `string` | `"file"` | Where to write heartbeats: `"file"`, `"stdout"`, `"stderr"`, or `"none"`. |
| `logFile` | `string` | `~/.local/state/opencode-heartbeat/heartbeat.ndjson` | Path used when `output` is `"file"`. |

## Viewing heartbeats

By default lines are appended to:

```bash
~/.local/state/opencode-heartbeat/heartbeat.ndjson
# or $XDG_STATE_HOME/opencode-heartbeat/heartbeat.ndjson
```

```bash
tail -f ~/.local/state/opencode-heartbeat/heartbeat.ndjson | jq .
```

To restore the old pipe-to-watchdog behavior:

```json
["opencode-heartbeat", { "output": "stdout" }]
```

## How it works

### Stall Detection
A session is considered "stalled" if its status is `busy` (a turn is in progress) but no progress events (message updates, tool starts, etc.) have been received for `stallMs`.

### Subagent Recovery
If `childStallAction` is set to `"abort-resume-parent"` and a child session (subagent) stalls:
1. The child session is **aborted** to unstick its current loop.
2. The plugin waits up to `abortWaitMs` for the child to become idle.
3. A synthetic user message is sent to the **parent** session with instructions to resume the task using the existing `task_id`.

This "soft resume" allows the parent agent to handle the recovery naturally, ensuring the delegated task continues from where it left off.

## License

[MIT](LICENSE)
