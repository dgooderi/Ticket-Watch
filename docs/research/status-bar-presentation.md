# VS Code status-bar presentation

Research date: 2026-12-29.

## Findings

- `StatusBarItem` supports dynamic text and a command invoked on click, so a label and a click action are supported primitives. [Source](https://code.visualstudio.com/api/references/vscode-api#StatusBarItem)
- The documented `backgroundColor` API supports only `statusBarItem.errorBackground` and `statusBarItem.warningBackground`. An arbitrary green background is not a supported status-bar item background. The actual warning and error colors depend on the active theme; the API does not guarantee literal yellow or red. [API source](https://code.visualstudio.com/api/references/vscode-api#StatusBarItem), [theme colors](https://code.visualstudio.com/api/references/theme-color#status-bar-colors)
- A foreground color can be specified, but VS Code may override it when a background color is set to maintain readability. Exact black or white foreground text therefore cannot be guaranteed with those backgrounds. [Source](https://code.visualstudio.com/api/references/vscode-api#StatusBarItem)
- VS Code's status-bar UX guidance discourages custom colors and reserves warning/error backgrounds for prominent special cases. [Source](https://code.visualstudio.com/api/ux-guidelines/status-bar)

## Decision implications

The requested exact green/yellow/red backgrounds and guaranteed foreground colors are not all available through the documented status-bar item API. A user decision is needed on supported theme-aware alternatives; a working count and active-session identification remain separate questions.
