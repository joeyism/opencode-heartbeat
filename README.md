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

This is a plugin for [OpenCode](https://github.com/opencode-ai). 

You can easily enable this plugin globally by adding it to your `opencode.json` (or `opencode.jsonc`) configuration file under the `plugins` array.

```json
{
  "plugins": [
    "opencode-heartbeat"
  ]
}
```

Once added to your configuration, OpenCode will automatically load and activate the plugin whenever it starts.

Alternatively, if you are configuring OpenCode programmatically via the SDK, you can register it like this:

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
