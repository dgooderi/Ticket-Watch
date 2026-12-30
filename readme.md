# Token Watch

Token Watch shows **observed cumulative model-call tokens** for Copilot Chat in the VS Code status bar. It reads local OpenTelemetry JSONL files and never sends telemetry itself. Copilot file export remains disabled unless you already configured it or explicitly enable it through Token Watch.

## Setup

1. If Copilot file telemetry is already enabled in this VS Code profile, Token Watch automatically detects the enabled Agent Host and Local harness file exporters and reads their `outfile` paths. Otherwise, use **Token Watch: Configure Local Copilot Telemetry** from the Command Palette or the status-item menu. It asks for explicit confirmation before changing Copilot settings, writes files under Token Watch extension storage, and keeps content capture disabled. You can also configure export manually; see the [VS Code monitoring guide](https://code.visualstudio.com/docs/agents/guides/monitoring-agents).
2. Leave content capture disabled for each exporter. Check applicable environment variables and organization policies: these can affect the effective configuration. Telemetry files may still contain sensitive metadata, and other settings may enable content capture. Protect the files and do not commit them.
3. No Token Watch file setting is needed for detected exporters. If you need to use different files, set **Token Watch: Telemetry Files** (`tokenWatch.telemetryFiles`) to override automatic detection; list only local JSONL files that are readable. Token Watch will not replace an already active non-file exporter.
4. Reload VS Code if needed for telemetry configuration changes to take effect. After a Copilot request completes, click the Token Watch status item.

Automatic detection does not change telemetry settings. The explicit configure command sets the selected runtime to local file export and content capture off, and asks for confirmation first. It will not replace an already active non-file exporter. Organization policy may still override user settings. A missing file, malformed completed JSON line, or file larger than 50 MiB makes the count unavailable; details are shown in the status tooltip and the **Token Watch** Output channel. The final unterminated line is ignored until complete.

Alternatively, if you prefer to configure exporters manually, these entries can be added to your **user** `settings.json`, replacing `YOUR_USER` with your Windows account folder. Token Watch discovers the two output paths from the Copilot settings; the `tokenWatch.telemetryFiles` override is not required:

```json
{
  "chat.agentHost.otel.enabled": true,
  "chat.agentHost.otel.exporterType": "file",
  "chat.agentHost.otel.outfile": "C:\\Users\\YOUR_USER\\token-watch-agent.jsonl",
  "chat.agentHost.otel.captureContent": false,
  "github.copilot.chat.otel.enabled": true,
  "github.copilot.chat.otel.exporterType": "file",
  "github.copilot.chat.otel.outfile": "C:\\Users\\YOUR_USER\\token-watch-local.jsonl",
  "github.copilot.chat.otel.captureContent": false
}
```

Only configure the exporters you use. Copilot creates the output file when it emits telemetry.

Once installed in a VS Code profile, Token Watch discovers that profile's enabled Copilot file exporters in each desktop window; no per-window Token Watch path setup is required. The configure command writes settings only to the current profile, so separate profiles need separate consent/configuration. Each window can pin a different conversation. Because the default latest-request mode reads the shared telemetry file, a request in another window can change its guess. Remote and browser-based windows may need additional installation or telemetry configuration and have not yet been verified.

## Choosing a conversation

By default, Token Watch guesses the conversation with the most recent **user-initiated** completed call. This is not a reliable indicator of the chat currently selected in VS Code: switching chats without a request may not generate telemetry, and other activity can change the guess.

Click the status item and choose **Select a conversation** to pin a specific observed conversation. Use its last observed call time and ID to identify it; you can give it a local name through **Name this conversation**. Switch the actual chat in Copilot separately and select its corresponding Token Watch entry. The pinned selection persists until changed. Choose **Follow latest request** to return to the automatic guess.

Clicking the status item also shows the input/output breakdown. Below 75,000 total tokens it displays `SMART` with a green indicator; from 75,000 to 149,999 it displays `SMART` with the theme's warning background; at 150,000 or more it displays `DUMB` with the theme's error background. VS Code does not support arbitrary status-item background colors, so exact colors depend on the theme. The item cannot automatically hide when a chat closes because the selected built-in chat is not available through a supported API.

## Limits

Counts cover only completed chat spans present in the configured files. Calls before telemetry was enabled, missing or rotated files, unsupported chat surfaces, and incomplete spans can make totals incomplete. The tooltip warns when incomplete chat spans were omitted. Avoid deleting or rotating telemetry files if you need their observed history.

The total sums input and output across calls, including input sent again in later calls. It is **not** the current context-window size, billing usage, or a guaranteed lifetime conversation total. Conversation IDs, initiator attributes, and telemetry formats are external to this extension and may change.

## Development

Run `npm test` for the focused Node.js tests. To try the extension, open this folder in VS Code and launch an Extension Development Host with the **Run Extension** command; use the Token Watch setup command or configure telemetry in the host's effective user settings before sending requests. A separate disposable VS Code process and profile are required for an isolated telemetry experiment.