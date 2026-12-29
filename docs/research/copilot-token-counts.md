# Copilot Chat token-count availability

Research date: 2026-12-29.

## Findings

- VS Code documents opt-in OpenTelemetry export for agent interactions. It is off by default; Agent Host and Local harness/extension-hosted sessions use different settings, and Agent Host settings are marked experimental. The documented exporters include local JSON-lines files, local SQLite span persistence, and OTLP endpoints. [Source](https://code.visualstudio.com/docs/agents/guides/monitoring-agents#enable-otel-monitoring)
- The documented `invoke_agent` span includes a conversation session ID and total input and output tokens; `chat` spans include input and output tokens for individual model calls. The documentation also lists token-usage metrics and per-turn events. This establishes that some agent telemetry can contain counts, not that every Copilot Chat mode emits complete counts. [Source](https://code.visualstudio.com/docs/agents/guides/monitoring-agents#what-gets-collected)
- Parent agent spans and child chat spans can represent overlapping usage. An implementation would need to establish the semantics for its chosen runtime and avoid adding both levels together. Historical completeness, timing, session switching, and whether an already-active conversation can be identified remain unverified. [Source](https://code.visualstudio.com/docs/agents/guides/monitoring-agents#traces)
- The documented `ChatContext.history` is scoped to the current chat participant; it is not documented as a general API for reading the active built-in Copilot conversation's cumulative token usage. No stable public extension API for identifying the currently selected built-in Copilot conversation and obtaining its cumulative input/output counts was found in the reviewed API documentation. This is not proof that no such mechanism exists. [Source](https://code.visualstudio.com/api/references/vscode-api#ChatContext)
- Telemetry can include session identifiers, model information, and repository metadata. Prompt, response, and tool content require explicit content capture; enabling or redirecting telemetry could affect existing monitoring. A local file or endpoint is a possible avenue to evaluate, not an approved source or a guarantee of complete data. [Source](https://code.visualstudio.com/docs/agents/guides/monitoring-agents#security-and-privacy)

## Decision implications

Before selecting a source, verify the installed VS Code and Copilot runtime's actual signals, user consent, compatibility with existing telemetry, completeness for restored conversations, and a supported way to associate telemetry with the selected chat. Do not silently substitute partial or estimated counts for the requested cumulative total.
