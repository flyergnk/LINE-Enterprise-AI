#!/usr/bin/env node
// Synthetic stand-in for the Hermes Agent CLI (Hermes integration stage 2a/2b). It never calls a real model endpoint.
// Shape mirrors fixtures/bridge-cli.cjs: hermes-cli.cjs <scenario> [args...]
//   --version   the version banner the executable resolver detects Hermes from
//   echo        reads stdin fully, then writes simulated stream-json events carrying the launch payload
//   split       the echo events, each written in two stdout chunks (the reader must reassemble half-lines)
//   truncated   a run killed before its final `result`: two events, then a non-zero exit
//   fail        writes a failed `result` event and exits non-zero
const [scenario, ...args] = process.argv.slice(2);
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const now = () => Date.now();
// The real session id shape is `local-<64 hex>`; `--resume` names one of these.
const SESSION = 'local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8';
// The simulated stream-json schema follows the real v0.23.6 sample: `system/init`, `tool_use`, `tool_result`,
// incremental `text`, and a final `result` event (the payload rides it, the same trick as the echo scenario
// of bridge-cli.cjs).
const streamEvents = (input, payload) => [
  { type: 'system', subtype: 'init', model: 'synthetic', session_id: '', timestamp: now() },
  { type: 'tool_use', name: 'fake_tool', tool_call_id: 'call_fake_1', input: { echo: input }, timestamp: now() },
  { type: 'tool_result', name: 'fake_tool', tool_call_id: 'call_fake_1', output: 'ok', duration_ms: 1, is_error: false, timestamp: now() },
  { type: 'text', text: '合成回覆', timestamp: now() },
  { type: 'result', session_id: SESSION, exit_code: 0, text: payload, tokens: { input: 1, output: 2, total: 3, cache_read: 0, cache_write: 0 }, duration_ms: 5, timestamp: now() },
];

if (scenario === '--version') {
  process.stdout.write('Hermes Agent v0.23.6+3360.g13c2475 (2026.9.24) · stable · local 13c2475a8ca6\n');
  return;
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const payload = JSON.stringify({ args, cwd: process.cwd(), input });
  if (scenario === 'echo') {
    for (const event of streamEvents(input, payload)) send(event);
    return;
  }
  if (scenario === 'split') {
    // Write every event in two stdout chunks so the reader must reassemble events split across chunks.
    const writeInHalves = async value => {
      const line = JSON.stringify(value) + '\n';
      const cut = Math.ceil(line.length / 2);
      process.stdout.write(line.slice(0, cut));
      await new Promise(resolve => setTimeout(resolve, 5));
      process.stdout.write(line.slice(cut));
    };
    (async () => {
      for (const event of streamEvents(input, payload)) await writeInHalves(event);
    })();
    return;
  }
  if (scenario === 'truncated') {
    // A run killed before its final `result`: events, then a non-zero exit and nothing else.
    send({ type: 'system', subtype: 'init', model: 'synthetic', session_id: '', timestamp: now() });
    send({ type: 'text', text: '合成中斷回覆', timestamp: now() });
    process.exitCode = 1;
    return;
  }
  if (scenario === 'fail') {
    send({ type: 'result', session_id: SESSION, exit_code: 1, text: '', tokens: { input: 0, output: 0, total: 0, cache_read: 0, cache_write: 0 }, duration_ms: 1, timestamp: now(), error: 'synthetic failure' });
    process.exitCode = 1;
    return;
  }
  process.stderr.write(`hermes-cli.cjs: unknown scenario '${scenario ?? ''}'\n`);
  process.exitCode = 64;
});