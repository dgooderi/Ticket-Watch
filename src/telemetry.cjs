const fs = require('node:fs/promises');
const path = require('node:path');

const MAX_FILE_BYTES = 50 * 1024 * 1024;

function compareTimes(a, b) {
  return a[0] - b[0] || a[1] - b[1];
}

function validTime(value) {
  return Array.isArray(value) && value.length === 2 &&
    Number.isSafeInteger(value[0]) && Number.isInteger(value[1]) &&
    value[1] >= 0 && value[1] < 1000000000 &&
    Number.isFinite(new Date(value[0] * 1000).getTime());
}

function collect(spans) {
  const conversations = new Map();
  const seen = new Set();
  let incomplete = 0;
  let missingUserTime = false;

  for (const span of spans) {
    const attributes = span && span.attributes;
    if (!attributes || attributes['gen_ai.operation.name'] !== 'chat') continue;
    const id = attributes['gen_ai.conversation.id'];
    const input = attributes['gen_ai.usage.input_tokens'];
    const output = attributes['gen_ai.usage.output_tokens'];
    const userInitiated = attributes['github.copilot.initiator'] === 'user';
    if (typeof id !== 'string' || !id || !Number.isSafeInteger(input) || input < 0 ||
        !Number.isSafeInteger(output) || output < 0 ||
        typeof span.traceId !== 'string' || !span.traceId ||
        typeof span.spanId !== 'string' || !span.spanId) {
      incomplete++;
      if (userInitiated) missingUserTime = true;
      continue;
    }

    const key = `${span.traceId}:${span.spanId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const previous = conversations.get(id) || {
      id, input: 0, output: 0, calls: 0, lastTime: null, lastUserTime: null
    };
    if (!Number.isSafeInteger(previous.input + input) ||
        !Number.isSafeInteger(previous.output + output) ||
        !Number.isSafeInteger(previous.input + input + previous.output + output)) {
      throw new Error('Token totals exceed the supported numeric range.');
    }
    previous.input += input;
    previous.output += output;
    previous.calls++;
    if (validTime(span.endTime)) {
      if (!previous.lastTime || compareTimes(span.endTime, previous.lastTime) > 0) {
        previous.lastTime = span.endTime;
      }
      if (userInitiated && (!previous.lastUserTime ||
          compareTimes(span.endTime, previous.lastUserTime) > 0)) {
        previous.lastUserTime = span.endTime;
      }
    } else if (userInitiated) {
      missingUserTime = true;
    }
    conversations.set(id, previous);
  }

  const candidates = [...conversations.values()]
    .filter(conversation => conversation.lastUserTime)
    .sort((a, b) => compareTimes(b.lastUserTime, a.lastUserTime));
  let latestUserId = null;
  let selectionIssue = null;
  if (missingUserTime) {
    selectionIssue = 'A user-initiated span is incomplete or has no valid end time.';
  } else if (!candidates.length) {
    selectionIssue = 'No completed user-initiated chat call was observed.';
  } else if (candidates[1] &&
      compareTimes(candidates[0].lastUserTime, candidates[1].lastUserTime) === 0) {
    selectionIssue = 'The latest user-initiated call times are tied.';
  } else {
    latestUserId = candidates[0].id;
  }

  return { conversations: [...conversations.values()], latestUserId, selectionIssue, incomplete };
}

async function readTelemetry(files) {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('Enable a Copilot local file exporter or configure Token Watch telemetry file paths.');
  }
  if (files.some(file => typeof file !== 'string' || !path.isAbsolute(file))) {
    throw new Error('Telemetry file paths must be absolute.');
  }
  const resolved = files.map(file => path.normalize(file));
  const unique = new Set(resolved.map(file => process.platform === 'win32' ? file.toLowerCase() : file));
  if (unique.size !== resolved.length) throw new Error('Remove duplicate telemetry file paths.');

  const results = await Promise.all(resolved.map(async file => {
    let data;
    try {
      const stat = await fs.stat(file);
      if (stat.size > MAX_FILE_BYTES) {
        throw new Error(`file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
      }
      data = await fs.readFile(file, 'utf8');
      if (Buffer.byteLength(data, 'utf8') > MAX_FILE_BYTES) {
        throw new Error(`file exceeds ${MAX_FILE_BYTES / 1024 / 1024} MiB`);
      }
    } catch (error) {
      throw new Error(`Cannot read ${path.basename(file)}: ${error.message}`);
    }
    const lines = data.split('\n');
    lines.pop();
    return lines.flatMap((line, index) => {
      if (!line.trim()) return [];
      try {
        return [JSON.parse(line)];
      } catch {
        throw new Error(`Invalid JSON in ${path.basename(file)} at line ${index + 1}.`);
      }
    });
  }));
  return collect(results.flat());
}

module.exports = { collect, readTelemetry };
