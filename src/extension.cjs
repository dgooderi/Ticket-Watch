const fs = require('node:fs/promises');
const path = require('node:path');
const { readTelemetry } = require('./telemetry.cjs');

const STATE_KEY = 'tokenWatch.selection';
const LABELS_KEY = 'tokenWatch.labels';
const formatNumber = new Intl.NumberFormat();
const EXPORTERS = [
  {
    section: 'chat.agentHost.otel',
    label: 'Copilot Agent Host',
    fileName: 'agent-host-otel.jsonl'
  },
  {
    section: 'github.copilot.chat.otel',
    label: 'Copilot Chat (Local harness)',
    fileName: 'local-harness-otel.jsonl'
  }
];

function statusFor(total) {
  if (total < 75000) return { text: `${formatNumber.format(total)} SMART`, level: 'normal' };
  if (total < 150000) return { text: `${formatNumber.format(total)} SMART`, level: 'warning' };
  return { text: `${formatNumber.format(total)} DUMB`, level: 'error' };
}

function configuredTelemetryFiles(vscode) {
  const tokenWatch = vscode.workspace.getConfiguration('tokenWatch');
  const configuredFiles = tokenWatch.get('telemetryFiles', []);
  if (configuredFiles.length) return configuredFiles;

  const files = new Map();
  for (const section of ['chat.agentHost.otel', 'github.copilot.chat.otel']) {
    const configuration = vscode.workspace.getConfiguration(section);
    if (configuration.get('enabled') !== true ||
        configuration.get('exporterType') !== 'file' ||
        configuration.get('captureContent') === true) continue;
    const file = configuration.get('outfile');
    if (typeof file === 'string' && file.trim()) {
      const normalized = path.normalize(file);
      const key = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
      if (!files.has(key)) files.set(key, file);
    }
  }
  return [...files.values()];
}

async function configureTelemetry(vscode, context) {
  const selected = await vscode.window.showQuickPick(EXPORTERS.map(exporter => ({
    label: exporter.label,
    description: exporter.section
  })), {
    canPickMany: true,
    title: 'Choose Copilot telemetry sources',
    placeHolder: 'Select the Copilot chat runtimes you use.'
  });
  if (!selected || !selected.length) return;

  const exporters = selected.map(item => EXPORTERS.find(exporter => exporter.section === item.description));
  const conflicts = exporters.filter(exporter => {
    const configuration = vscode.workspace.getConfiguration(exporter.section);
    return configuration.get('enabled') === true && configuration.get('exporterType') !== 'file';
  });
  if (conflicts.length) {
    const names = conflicts.map(exporter => exporter.label).join(', ');
    await vscode.window.showWarningMessage(
      `Token Watch left ${names} unchanged because an active non-file exporter may have an existing destination. Configure a separate file exporter or use the Token Watch file override.`
    );
    return;
  }

  const approval = await vscode.window.showWarningMessage(
    'Enable local OpenTelemetry file export for the selected Copilot runtimes? Token Watch will update this VS Code profile, reuse existing file-export paths when configured, otherwise create files in its extension storage, and keep prompt/response content capture disabled. This changes Copilot telemetry settings; review your organization policies before continuing.',
    { modal: true },
    'Enable local file export'
  );
  if (approval !== 'Enable local file export') return;

  const storagePath = context.globalStorageUri.fsPath;
  await fs.mkdir(storagePath, { recursive: true });
  for (const exporter of exporters) {
    const configuration = vscode.workspace.getConfiguration(exporter.section);
    const existingFile = configuration.get('exporterType') === 'file' &&
      configuration.get('outfile');
    const outfile = typeof existingFile === 'string' && existingFile.trim()
      ? existingFile
      : path.join(storagePath, exporter.fileName);
    if (outfile === path.join(storagePath, exporter.fileName)) {
      const handle = await fs.open(outfile, 'a');
      await handle.close();
    }
    await configuration.update('exporterType', 'file', vscode.ConfigurationTarget.Global);
    await configuration.update('outfile', outfile, vscode.ConfigurationTarget.Global);
    await configuration.update('captureContent', false, vscode.ConfigurationTarget.Global);
    await configuration.update('enabled', true, vscode.ConfigurationTarget.Global);
  }
  await vscode.window.showInformationMessage(
    'Local Copilot telemetry file export is configured for this VS Code profile. Reload VS Code if new requests do not appear.'
  );
}

function createController(vscode, context, load = readTelemetry) {
  const output = vscode.window.createOutputChannel('Token Watch');
  const status = vscode.window.createStatusBarItem('tokenWatch.usage', vscode.StatusBarAlignment.Right, 100);
  status.name = 'Token Watch';
  status.command = 'tokenWatch.showDetails';
  let selection = context.globalState.get(STATE_KEY) || { mode: 'latest' };
  let labels = context.globalState.get(LABELS_KEY) || {};
  let result = null;
  let error = 'Waiting for telemetry.';
  let previousError = null;
  let refreshPromise = null;
  let refreshPending = false;
  let disposed = false;

  function selectedConversation() {
    if (!result) return undefined;
    const id = selection.mode === 'manual' ? selection.id : result.latestUserId;
    return result.conversations.find(conversation => conversation.id === id);
  }

  function displayName(conversation) {
    return labels[conversation.id] || `Conversation ${conversation.id.slice(0, 8)}`;
  }

  function draw() {
    const conversation = selectedConversation();
    status.backgroundColor = undefined;
    status.color = undefined;
    if (error || !conversation) {
      status.text = '$(warning) Token count unavailable';
      const reason = error || (selection.mode === 'manual'
        ? 'The selected conversation is not present in the configured files.'
        : result.selectionIssue);
      status.tooltip = `${reason} Click for Token Watch options.`;
      status.show();
      return;
    }
    const view = statusFor(conversation.input + conversation.output);
    status.text = `$(circle-filled) ${view.text}`;
    if (view.level === 'normal') status.color = new vscode.ThemeColor('charts.green');
    if (view.level === 'warning') status.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    if (view.level === 'error') status.backgroundColor = new vscode.ThemeColor('statusBarItem.errorBackground');
    const mode = selection.mode === 'manual' ? 'Manually selected' : 'Latest request guess';
    const incomplete = result.incomplete ? `\n${result.incomplete} incomplete chat span(s) were omitted.` : '';
    status.tooltip = `${displayName(conversation)} (${mode})\nObserved input: ${formatNumber.format(conversation.input)}\nObserved output: ${formatNumber.format(conversation.output)}\nObserved calls: ${conversation.calls}${incomplete}\nClick for details and conversation selection.`;
    status.show();
  }

  async function loadTelemetry() {
    do {
      refreshPending = false;
      try {
        const files = configuredTelemetryFiles(vscode);
        const next = await load(files);
        if (disposed) return;
        result = next;
        error = null;
        previousError = null;
      } catch (cause) {
        if (disposed) return;
        result = null;
        error = cause instanceof Error ? cause.message : String(cause);
        if (error !== previousError) {
          output.appendLine(`Token Watch: ${error}`);
          previousError = error;
        }
      }
    } while (refreshPending && !disposed);
    if (!disposed) draw();
  }

  function refresh() {
    if (disposed) return Promise.resolve();
    if (refreshPromise) {
      refreshPending = true;
      return refreshPromise;
    }
    refreshPromise = loadTelemetry().finally(() => {
      refreshPromise = null;
    });
    return refreshPromise;
  }

  async function saveSelection(next) {
    await context.globalState.update(STATE_KEY, next);
    selection = next;
    draw();
  }

  async function selectConversation() {
    if (!result || !result.conversations.length) {
      await vscode.window.showInformationMessage(error || 'No conversations found in the detected telemetry files.');
      return;
    }
    const items = [...result.conversations]
      .sort((a, b) => {
        if (!a.lastTime) return b.lastTime ? 1 : a.id.localeCompare(b.id);
        if (!b.lastTime) return -1;
        return b.lastTime[0] - a.lastTime[0] || b.lastTime[1] - a.lastTime[1];
      })
      .map(conversation => ({
        label: displayName(conversation),
        description: conversation.id === result.latestUserId ? 'latest request guess' : '',
        detail: `${conversation.id} | Last observed: ${conversation.lastTime ? new Date(conversation.lastTime[0] * 1000).toLocaleString() : 'unknown'} | ${formatNumber.format(conversation.input + conversation.output)} tokens`,
        id: conversation.id
      }));
    const selected = await vscode.window.showQuickPick(items, {
      title: 'Select the conversation to track',
      placeHolder: 'Match by last observed time or ID; this does not switch Copilot Chat.',
      matchOnDescription: true,
      matchOnDetail: true
    });
    if (selected) await saveSelection({ mode: 'manual', id: selected.id });
  }

  async function renameConversation(conversation) {
    const name = await vscode.window.showInputBox({
      title: 'Name this telemetry conversation',
      prompt: 'The label is local to Token Watch and does not rename the Copilot chat.',
      value: labels[conversation.id] || ''
    });
    if (name === undefined) return;
    const next = { ...labels };
    if (name.trim()) next[conversation.id] = name.trim();
    else delete next[conversation.id];
    await context.globalState.update(LABELS_KEY, next);
    labels = next;
    draw();
  }

  async function showDetails() {
    const conversation = selectedConversation();
    const title = conversation
      ? `${displayName(conversation)}: ${formatNumber.format(conversation.input)} input + ${formatNumber.format(conversation.output)} output`
      : 'Token count unavailable';
    const items = [
      { label: 'Select a conversation', action: 'select', detail: 'Track a specific conversation until you select another.' },
      { label: 'Follow latest request', action: 'latest', detail: 'Guess from the latest user-initiated call; chat switches alone are not detected.' },
      { label: 'Configure local Copilot telemetry', action: 'configureTelemetry' },
      { label: 'Open Agent Host telemetry settings', action: 'agentHostSettings' },
      { label: 'Open Local harness telemetry settings', action: 'localHarnessSettings' },
      { label: 'Open Token Watch file override', action: 'settings' }
    ];
    if (conversation) items.splice(1, 0, { label: 'Name this conversation', action: 'rename' });
    const mode = selection.mode === 'manual' ? 'Manual selection' : 'Latest request guess';
    const note = result && result.incomplete ? ` ${result.incomplete} incomplete chat span(s) omitted.` : '';
    const chosen = await vscode.window.showQuickPick(items, {
      title,
      placeHolder: `${mode}. Counts are observed usage, not context-window size.${note}`
    });
    if (!chosen) return;
    if (chosen.action === 'select') await selectConversation();
    if (chosen.action === 'rename' && conversation) await renameConversation(conversation);
    if (chosen.action === 'latest') await saveSelection({ mode: 'latest' });
    if (chosen.action === 'configureTelemetry') await configureTelemetry(vscode, context);
    if (chosen.action === 'agentHostSettings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', '@id:chat.agentHost.otel.enabled');
    }
    if (chosen.action === 'localHarnessSettings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', '@id:github.copilot.chat.otel.enabled');
    }
    if (chosen.action === 'settings') {
      await vscode.commands.executeCommand('workbench.action.openSettings', 'tokenWatch.telemetryFiles');
    }
  }

  function run(action) {
    return (...args) => Promise.resolve().then(() => action(...args)).catch(cause => {
      const message = cause instanceof Error ? cause.message : String(cause);
      output.appendLine(`Token Watch: ${message}`);
      return vscode.window.showErrorMessage(`Token Watch: ${message}`);
    });
  }

  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand('tokenWatch.showDetails', run(showDetails)),
    vscode.commands.registerCommand('tokenWatch.selectConversation', run(selectConversation)),
    vscode.commands.registerCommand('tokenWatch.configureTelemetry', run(() => configureTelemetry(vscode, context))),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (['tokenWatch.telemetryFiles', 'chat.agentHost.otel', 'github.copilot.chat.otel']
        .some(section => event.affectsConfiguration(section))) void refresh();
    })
  );
  const timer = setInterval(() => void refresh(), 5000);
  context.subscriptions.push({ dispose: () => { disposed = true; clearInterval(timer); } });
  draw();
  void refresh();
  return { refresh, selectedConversation };
}

function activate(context) {
  createController(require('vscode'), context);
}

module.exports = { activate, configuredTelemetryFiles, configureTelemetry, createController, statusFor };
