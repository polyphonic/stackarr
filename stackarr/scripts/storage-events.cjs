const { execFileSync, spawn } = require('node:child_process');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

const darwinHelper = join(__dirname, 'storage-events-darwin');
const linuxHelper = join(__dirname, 'storage-events-linux.py');
const unescapeMountInfo = (field) =>
  field.replace(/\\(040|011|012|134)/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));

// Synchronous, kernel metadata only. Fail rather than imply there are no mounts.
function mountTable() {
  if (process.platform === 'linux') {
    const data = readFileSync('/proc/self/mountinfo', 'utf8');
    if (!data.endsWith('\n')) throw new Error('Invalid Linux mountinfo snapshot');
    return data
      .slice(0, -1)
      .split('\n')
      .map((line) => {
        const fields = line.split(' ');
        const separator = fields.indexOf('-', 6);
        if (
          separator < 6 ||
          fields.length !== separator + 4 ||
          !fields[4].startsWith('/') ||
          !fields[5] ||
          !fields[separator + 2] ||
          !fields[separator + 3]
        ) {
          throw new Error('Invalid Linux mountinfo entry');
        }
        return {
          mountPoint: unescapeMountInfo(fields[4]),
          device: unescapeMountInfo(fields[separator + 2]),
          readOnly: fields[5].split(',').includes('ro') || fields[separator + 3].split(',').includes('ro')
        };
      });
  }
  if (process.platform === 'darwin') {
    const fields = execFileSync(darwinHelper, ['list'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5000
    }).split('\0');
    if (fields.pop() !== '' || fields.length === 0 || fields.length % 3 !== 0) {
      throw new Error('Invalid Darwin mount table snapshot');
    }
    const rows = [];
    for (let i = 0; i < fields.length; i += 3) {
      const [mountPoint, device, flag] = fields.slice(i, i + 3);
      if (!mountPoint.startsWith('/') || (flag !== '0' && flag !== '1')) {
        throw new Error('Invalid Darwin mount table entry');
      }
      rows.push({ mountPoint, device, readOnly: flag === '1' });
    }
    return rows;
  }
  throw new Error(`Mount table is unsupported on ${process.platform}`);
}

// Callbacks are asynchronous. Loss is terminal; the owner decides whether to restart.
// The returned function is idempotent and suppresses all further callbacks.
function subscribe({ onReady, onChange, onError }) {
  let child;
  let lines;
  let stopped = false;
  let ready = false;
  function stop() {
    if (stopped) return;
    stopped = true;
    lines?.close();
    child?.stdin.destroy();
    child?.kill();
  }
  function fail(error) {
    if (stopped) return;
    stop();
    onError(error);
  }
  try {
    const command =
      process.platform === 'darwin'
        ? [darwinHelper, ['watch']]
        : process.platform === 'linux'
          ? ['/usr/bin/python3', ['-I', linuxHelper]]
          : null;
    if (!command) throw new Error(`Mount events are unsupported on ${process.platform}`);
    child = spawn(...command, { stdio: ['pipe', 'pipe', 'ignore'] });
  } catch (error) {
    queueMicrotask(() => fail(error));
    return stop;
  }
  child.once('error', fail);
  child.once('close', (code, signal) =>
    fail(new Error(`Mount event listener exited ${signal ? `on ${signal}` : `with status ${code}`}`))
  );
  child.stdin.on('error', fail);
  lines = createInterface({ input: child.stdout, crlfDelay: Infinity, terminal: false });
  lines.on('error', fail);
  lines.on('line', (line) => {
    if (stopped) return;
    if (!ready && line === 'ready') {
      ready = true;
      onReady();
    } else if (ready && line === 'change') {
      onChange();
    } else {
      fail(new Error('Invalid mount event listener message'));
    }
  });
  return stop;
}

module.exports = { subscribe, mountTable };
