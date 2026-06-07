# OpenCode Heartbeat Plugin

OpenCode plugin that emits heartbeat JSON lines to stdout for external watchdogs

## Installation

```bash
npm install opencode-heartbeat
```

## Features

- Emits continuous JSON telemetry (`heartbeat`) to `stdout`.
- Perfect for external watchdogs, dashboards, or process managers (like Harbor).
- Tracks tool execution states (`before`, `after`, `running`, `idle`).
- Maintains keep-alive signals for long-running bash commands.

## Usage

This is a plugin for [OpenCode](https://github.com/opencode-ai). You can register it in your OpenCode configuration or agent setup:

```typescript
import { configureAgent } from '@opencode-ai/sdk';
import plugin from 'opencode-heartbeat';

const agent = configureAgent({
  plugins: [
    plugin({
      // Provide configuration options here
    })
  ]
});
```

## License

[MIT](LICENSE)
