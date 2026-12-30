const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { collect, readTelemetry } = require('../src/telemetry.cjs');

function span(id, input, output, second, initiator = 'user', spanId = String(second)) {
  return {
    traceId: 'trace',
    spanId,
    endTime: [second, 0],
    attributes: {
      'gen_ai.operation.name': 'chat',
      'gen_ai.conversation.id': id,
      'gen_ai.usage.input_tokens': input,
      'gen_ai.usage.output_tokens': output,
      'github.copilot.initiator': initiator
    }
  };
}

test('aggregates unique chat calls and guesses the latest user request, not the latest agent call', () => {
  const first = span('older', 100, 5, 1);
  const result = collect([
    first, first,
    span('newer', 30, 2, 2),
    span('older', 20, 1, 3, 'agent'),
    { attributes: { 'gen_ai.operation.name': 'other' } }
  ]);
  assert.deepEqual(result.conversations.map(({ id, input, output, calls }) => ({ id, input, output, calls })), [
    { id: 'older', input: 120, output: 6, calls: 2 },
    { id: 'newer', input: 30, output: 2, calls: 1 }
  ]);
  assert.equal(result.latestUserId, 'newer');
  assert.equal(result.incomplete, 0);
});

test('does not guess when user-call times are tied or an eligible span is incomplete', () => {
  const a = span('a', 1, 1, 2, 'user', 'a');
  const b = span('b', 1, 1, 2, 'user', 'b');
  assert.equal(collect([a, b]).latestUserId, null);
  b.endTime = undefined;
  assert.match(collect([a, b]).selectionIssue, /valid end time/);
  b.endTime = [3, 0];
  delete b.attributes['gen_ai.usage.output_tokens'];
  const result = collect([a, b]);
  assert.equal(result.incomplete, 1);
  assert.equal(result.latestUserId, null);
});

test('reads complete JSON lines, waits for a partial line, and surfaces invalid or missing files', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'token-watch-test-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'spans.jsonl');
  await fs.writeFile(file, `${JSON.stringify(span('a', 9, 3, 1))}\n{"partial":`);
  assert.equal((await readTelemetry([file])).conversations[0].input, 9);
  await fs.appendFile(file, 'invalid}\n');
  await assert.rejects(readTelemetry([file]), /Invalid JSON.*line 2/);
  await assert.rejects(readTelemetry([path.join(directory, 'missing.jsonl')]), /Cannot read/);
  await assert.rejects(readTelemetry([]), /Enable a Copilot local file exporter/);
  await assert.rejects(readTelemetry([file, file]), /duplicate/);
});

test('rejects totals outside the safe integer range', () => {
  assert.throws(() => collect([
    span('a', Number.MAX_SAFE_INTEGER, 0, 1),
    span('a', 1, 0, 2)
  ]), /numeric range/);
});
