const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { configuredTelemetryFiles, createController, statusFor } = require('../src/extension.cjs');
const { collect } = require('../src/telemetry.cjs');

function span(id, input, second) {
  return {
    traceId: 'trace',
    spanId: `${id}-${second}`,
    endTime: [second, 0],
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': id,
      'gen_ai.usage.input_tokens': input,
      'gen_ai.usage.output_tokens': 7,
      'github.copilot.initiator': 'user'
    }
  };
}

function host(state = new Map(), configuration = {}, globalStoragePath = 'C:\\token-watch-storage') {
  const commands = new Map();
  const picks = [];
  const warningChoices = [];
  const status = { show() {}, dispose() {} };
  const output = { lines: [], appendLine(line) { this.lines.push(line); }, dispose() {} };
  const messages = [];
  const warningCalls = [];
  const vscode = {
    ThemeColor: class ThemeColor { constructor(id) { this.id = id; } },
    StatusBarAlignment: { Right: 2 },
    ConfigurationTarget: { Global: 1 },
    window: {
      createOutputChannel: () => output,
      createStatusBarItem: () => status,
      showQuickPick: async items => {
        const find = picks.shift();
        return find && find(items);
      },
      showInputBox: async () => 'My chat',
      showInformationMessage: async message => { messages.push(message); },
      showWarningMessage: async (...args) => {
        warningCalls.push(args);
        const [message] = args;
        messages.push(message);
        return warningChoices.shift();
      },
      showErrorMessage: async message => { throw new Error(message); }
    },
    workspace: {
      getConfiguration: section => {
        configuration[section] = configuration[section] || {};
        return {
          get: (key, fallback) => key in configuration[section] ? configuration[section][key] : fallback,
          update: async (key, value) => { configuration[section][key] = value; }
        };
      },
      onDidChangeConfiguration: () => ({ dispose() {} })
    },
    commands: {
      registerCommand: (id, command) => {
        commands.set(id, command);
        return { dispose() {} };
      },
      executeCommand: async () => {}
    }
  };
  const context = {
    subscriptions: [],
    globalStorageUri: { fsPath: globalStoragePath },
    globalState: {
      get: key => state.get(key),
      update: async (key, value) => { state.set(key, value); }
    }
  };
  return { vscode, context, commands, picks, warningChoices, warningCalls, status, output, state, configuration, messages };
}

test('uses the exact SMART and DUMB boundaries', () => {
  assert.equal(statusFor(74999).level, 'normal');
  assert.equal(statusFor(75000).level, 'warning');
  assert.equal(statusFor(149999).level, 'warning');
  assert.equal(statusFor(150000).level, 'error');
  assert.match(statusFor(149999).text, / SMART$/);
  assert.match(statusFor(150000).text, / DUMB$/);
});

test('discovers enabled Copilot file exporters and deduplicates shared destinations', () => {
  const mock = host(new Map(), {
    'tokenWatch': { telemetryFiles: [] },
    'chat.agentHost.otel': { enabled: true, exporterType: 'file', captureContent: false, outfile: 'C:\\telemetry.jsonl' },
    'github.copilot.chat.otel': { enabled: true, exporterType: 'file', outfile: 'C:\\telemetry.jsonl' }
  });
  if (process.platform === 'win32') {
    mock.configuration['github.copilot.chat.otel'].outfile = 'c:\\TELEMETRY.jsonl';
  }
  assert.deepEqual(configuredTelemetryFiles(mock.vscode), ['C:\\telemetry.jsonl']);
});

test('prefers explicit Token Watch files and ignores disabled or non-file exporters', () => {
  const mock = host(new Map(), {
    'tokenWatch': { telemetryFiles: ['C:\\override.jsonl'] },
    'chat.agentHost.otel': { enabled: false, exporterType: 'file', outfile: 'C:\\disabled.jsonl' },
    'github.copilot.chat.otel': { enabled: true, exporterType: 'otlp', outfile: 'C:\\not-a-file.jsonl' }
  });
  assert.deepEqual(configuredTelemetryFiles(mock.vscode), ['C:\\override.jsonl']);
  const automatic = host(new Map(), {
    'tokenWatch': { telemetryFiles: [] },
    'chat.agentHost.otel': { enabled: true, exporterType: 'file', captureContent: true, outfile: 'C:\\captured-content.jsonl' },
    'github.copilot.chat.otel': { enabled: true, exporterType: 'otlp', outfile: 'C:\\not-a-file.jsonl' }
  });
  assert.deepEqual(configuredTelemetryFiles(automatic.vscode), []);
});

test('configures local exporters only after consent and preserves active non-file exporters', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'token-watch-config-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const mock = host(new Map(), {}, directory);
  const controller = createController(mock.vscode, mock.context, async () => ({
    conversations: [], latestUserId: null, selectionIssue: 'No calls yet.', incomplete: 0
  }));
  t.after(() => mock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await controller.refresh();
  mock.picks.push(items => items.filter(item => item.description === 'chat.agentHost.otel'));
  mock.warningChoices.push(undefined);
  await mock.commands.get('tokenWatch.configureTelemetry')();
  assert.equal(mock.warningCalls[0][1].modal, true);
  assert.equal(mock.configuration['chat.agentHost.otel'].enabled, undefined);

  mock.picks.push(items => items.filter(item => item.description === 'chat.agentHost.otel'));
  mock.warningChoices.push('Enable local file export');
  await mock.commands.get('tokenWatch.configureTelemetry')();
  assert.equal(mock.configuration['chat.agentHost.otel'].enabled, true);
  assert.equal(mock.configuration['chat.agentHost.otel'].exporterType, 'file');
  assert.equal(mock.configuration['chat.agentHost.otel'].captureContent, false);
  assert.equal(
    await fs.readFile(mock.configuration['chat.agentHost.otel'].outfile, 'utf8'),
    ''
  );

  const protectedMock = host(new Map(), {
    'chat.agentHost.otel': { enabled: true, exporterType: 'otlp' }
  }, directory);
  const protectedController = createController(protectedMock.vscode, protectedMock.context, async () => ({
    conversations: [], latestUserId: null, selectionIssue: 'No calls yet.', incomplete: 0
  }));
  t.after(() => protectedMock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await protectedController.refresh();
  protectedMock.picks.push(items => items.filter(item => item.description === 'chat.agentHost.otel'));
  await protectedMock.commands.get('tokenWatch.configureTelemetry')();
  assert.equal(protectedMock.configuration['chat.agentHost.otel'].exporterType, 'otlp');
  assert.match(protectedMock.messages.join('\n'), /left Copilot Agent Host unchanged/);
});

test('loads detected exporter telemetry into the status bar without a Token Watch path override', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'token-watch-autodiscovery-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'copilot.jsonl');
  await fs.writeFile(file, `${JSON.stringify(span('window-chat', 200, 1))}\n`);
  const mock = host(new Map(), {
    'tokenWatch': { telemetryFiles: [] },
    'chat.agentHost.otel': {
      enabled: true, exporterType: 'file', captureContent: false, outfile: file
    }
  });
  const controller = createController(mock.vscode, mock.context);
  t.after(() => mock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await controller.refresh();
  assert.equal(controller.selectedConversation().id, 'window-chat');
  assert.match(mock.status.text, /207 SMART/);
});

test('repeats an in-flight refresh when telemetry source settings change', async t => {
  const mock = host(new Map(), { 'tokenWatch': { telemetryFiles: ['C:\\first.jsonl'] } });
  const calls = [];
  let releaseFirstRead;
  const firstRead = new Promise(resolve => { releaseFirstRead = resolve; });
  const controller = createController(mock.vscode, mock.context, async files => {
    calls.push(files[0]);
    if (calls.length === 1) await firstRead;
    return { conversations: [], latestUserId: null, selectionIssue: 'No calls yet.', incomplete: 0 };
  });
  t.after(() => mock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await new Promise(resolve => setImmediate(resolve));
  mock.configuration.tokenWatch.telemetryFiles = ['C:\\second.jsonl'];
  const refresh = controller.refresh();
  releaseFirstRead();
  await refresh;
  assert.deepEqual(calls, ['C:\\first.jsonl', 'C:\\second.jsonl']);
});

test('manual selection stays pinned as new calls arrive, and latest mode follows them', async t => {
  const mock = host();
  let data = collect([span('older-chat', 100, 1), span('newer-chat', 200, 2)]);
  const controller = createController(mock.vscode, mock.context, async () => data);
  t.after(() => mock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await controller.refresh();
  assert.equal(controller.selectedConversation().id, 'newer-chat');
  mock.picks.push(items => items.find(item => item.id === 'older-chat'));
  await mock.commands.get('tokenWatch.selectConversation')();
  assert.equal(controller.selectedConversation().id, 'older-chat');
  assert.match(mock.status.tooltip, /Manually selected/);
  data = collect([
    span('older-chat', 100, 1), span('newer-chat', 200, 2),
    span('older-chat', 30, 3), span('newer-chat', 50, 4)
  ]);
  await controller.refresh();
  assert.equal(controller.selectedConversation().id, 'older-chat');
  assert.equal(controller.selectedConversation().input, 130);
  mock.picks.push(items => items.find(item => item.action === 'rename'));
  await mock.commands.get('tokenWatch.showDetails')();
  assert.match(mock.status.tooltip, /My chat/);
  assert.equal(mock.state.get('tokenWatch.selection').id, 'older-chat');
  assert.equal(mock.state.get('tokenWatch.labels')['older-chat'], 'My chat');
  mock.picks.push(items => items.find(item => item.action === 'latest'));
  await mock.commands.get('tokenWatch.showDetails')();
  assert.equal(controller.selectedConversation().id, 'newer-chat');
  assert.match(mock.status.tooltip, /Latest request guess/);
});

test('separate windows can pin and update different conversations from shared telemetry', async t => {
  const state = new Map();
  const first = host(state);
  const second = host(state);
  let data = collect([span('first-chat', 100, 1), span('second-chat', 200, 2)]);
  const firstController = createController(first.vscode, first.context, async () => data);
  const secondController = createController(second.vscode, second.context, async () => data);
  t.after(() => {
    first.context.subscriptions.forEach(subscription => subscription.dispose());
    second.context.subscriptions.forEach(subscription => subscription.dispose());
  });
  await Promise.all([firstController.refresh(), secondController.refresh()]);
  first.picks.push(items => items.find(item => item.id === 'first-chat'));
  second.picks.push(items => items.find(item => item.id === 'second-chat'));
  await first.commands.get('tokenWatch.selectConversation')();
  await second.commands.get('tokenWatch.selectConversation')();
  data = collect([
    span('first-chat', 100, 1), span('second-chat', 200, 2),
    span('first-chat', 30, 3), span('second-chat', 40, 4)
  ]);
  await Promise.all([firstController.refresh(), secondController.refresh()]);
  assert.equal(firstController.selectedConversation().id, 'first-chat');
  assert.equal(firstController.selectedConversation().input, 130);
  assert.equal(secondController.selectedConversation().id, 'second-chat');
  assert.equal(secondController.selectedConversation().input, 240);
});

test('reports read failures instead of showing stale successful counts', async t => {
  const mock = host();
  let fail = false;
  const controller = createController(mock.vscode, mock.context, async () => {
    if (fail) throw new Error('test read failure');
    return collect([span('chat', 100, 1)]);
  });
  t.after(() => mock.context.subscriptions.forEach(subscription => subscription.dispose()));
  await controller.refresh();
  assert.match(mock.status.text, /SMART/);
  fail = true;
  await controller.refresh();
  assert.match(mock.status.text, /unavailable/);
  assert.match(mock.status.tooltip, /test read failure/);
  assert.match(mock.output.lines.join('\n'), /test read failure/);
});
