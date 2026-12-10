#!/usr/bin/env node
// Synthetic stand-in for the Hermes Agent CLI (Hermes integration stage 2a). It never calls a real model endpoint.
// Shape mirrors fixtures/bridge-cli.cjs: hermes-cli.cjs <scenario> [args...]
//   --version   the version banner the executable resolver detects Hermes from
//   echo        reads stdin fully, then writes simulated stream-json events carrying the launch payload
//   fail        writes a failed `result` event and exits non-zero
const [scenario, ...args] = process.argv.slice(2);
const send = value => process.stdout.write(JSON.stringify(value) + '\n');
const now = () => Date.now();
// The real session id shape is `local-<64 hex>`; `--resume` names one of these.
const SESSION = 'local-8afb65d5898314a57f77c0716f2c5cfc4b48496d18c0f43e1b6c9c48cb4894c8';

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
    // The simulated stream-json schema follows the real v0.23.6 sample: `system/init`, `tool_use`,
    // `tool_result`, incremental `text`, and a final `result` event (the payload rides it, the same
    // trick as the echo scenario of bridge-cli.cjs).
    send({ type: 'system', subtype: 'init', model: 'synthetic', session_id: '', timestamp: now() });
    send({ type: 'tool_use', name: 'fake_tool', tool_call_id: 'call_fake_1', input: { echo: input }, timestamp: now() });
    send({ type: 'tool_result', name: 'fake_tool', tool_call_id: 'call_fake_1', output: 'ok', duration_ms: 1, is_error: false, timestamp: now() });
    send({ type: 'text', text: '合成回覆', timestamp: now() });
    send({ type: 'result', session_id: SESSION, exit_code: 0, text: payload, tokens: { input: 1, output: 2, total: 3, cache_read: 0, cache_write: 0 }, duration_ms: 5, timestamp: now() });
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