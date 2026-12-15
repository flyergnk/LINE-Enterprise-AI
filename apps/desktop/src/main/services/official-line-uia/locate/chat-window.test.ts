// T5.2 找聊天室窗：給定 LineUia 回應（假資料），斷言候選判斷與工具結果。
// - parseUiaResponseLine、parseCandidates、decideCandidates：純函式的輸入輸出。
// - createUiaClient：執行建置好的 dist/line-uia/v1/LineUia.exe 的 --pure 模式（不找 LINE、不碰 UIA），斷言回應。
// - createChatWindowFinder：UiaClient 是資料介面，這裡用固定的回應表（指令 → 回應），斷言輸出；不模擬程序或時間（ASTRA_REVIEW §2.5）。
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  createChatWindowFinder,
  createUiaClient,
  currentFilterEligible,
  decideCandidates,
  parseCandidates,
  parseUiaResponseLine,
  type UiaClient,
} from '../index.js';
import { LINE_UIA_EXE, LINE_UIA_RESOURCE_ROOT } from '../test-fixtures/uia.js';
import {
  ABORTED_EXPECTED,
  ABORTED_PARAMS,
  CHECK_VERSION_COMMAND,
  CONTENT_NAME_UNCERTAIN_CASE,
  CONTENT_ALREADY_OPEN_FAST_CASE,
  CONTENT_ALREADY_OPEN_FAST_SINGLE_CASE,
  CONTENT_CHAT_TYPE_CASE,
  CONTENT_OPEN_CASE,
  CONTENT_PREEXISTING_CASES,
  CONTENT_SHARED_MESSAGE_CASE,
  CONTENT_SINGLE_MISMATCH_CASE,
  CONTENT_SWAPPED_CASE,
  CONTENT_UNVERIFIABLE_CASE,
  CONTENT_VERIFY_FAILED_CASES,
  CURRENT_FILTER_ELIGIBLE_CASES,
  DECIDE_OPEN_CANDIDATE_CASE,
  DECIDE_REJECT_CANDIDATE_CASES,
  FINDER_AMBIGUOUS_EXPECTED,
  FINDER_AMBIGUOUS_INDEXES,
  FINDER_AMBIGUOUS_TABLE,
  FINDER_CONFIG,
  MISSING_TABLE_RESPONSE,
  FINDER_FAILURE_CASES,
  FINDER_OPEN_EXPECTED,
  FINDER_OPEN_TABLE,
  FINDER_PREEXISTING_EXPECTED,
  FINDER_PREEXISTING_TABLE,
  HIDDEN_PREVIEW_TEXT,
  INVALID_RESPONSE_LINES,
  MALFORMED_CANDIDATE_LISTS,
  MISSING_RESOURCE_EXPECTED,
  MISSING_RESOURCE_PARAMS,
  MISSING_RESOURCE_ROOT,
  PARSED_CANDIDATES_EXPECTED,
  PURE_CLIENT_ARGS,
  PURE_CLIENT_CASES,
  PURE_CLIENT_TIMEOUT_MS,
  RAW_CANDIDATES_INPUT,
  RESPONSE_LINE_CASES,
  WINDOW_NAME,
  EXPECTED_LINE_UIA_EXE_EXISTS,
  type ContentFinderCase,
  type WindowTable,
  FINDER_SEARCH_CASES, FINDER_SEARCH_FIRST_CASES, FINDER_SEARCH_FIRST_TABLE, WINDOW_EXPECTATION, FINDER_SEARCH_ROUTES, FINDER_OPEN_ROUTES,
  MESSAGE_OPEN_CASES,
} from '../test-fixtures/uia-chat-window-data.js';

/** 指令 → 回應的 UiaClient（固定回應，或依參數決定回應的資料表）。 */
function tableClient(table: WindowTable): UiaClient {
  return {
    request(command, params) {
      const entry = table[command];
      return Promise.resolve(entry === undefined ? MISSING_TABLE_RESPONSE : typeof entry === 'function' ? entry(params) : entry);
    },
  };
}

const signal = new AbortController().signal;
const find = (table: WindowTable) => createChatWindowFinder(tableClient(table), FINDER_CONFIG).find(WINDOW_NAME, signal);
const findWithContent = (c: ContentFinderCase) => createChatWindowFinder(tableClient(c.table), FINDER_CONFIG).find(WINDOW_NAME, signal, c.expectation);

describe('currentFilterEligible (0.1.21)', () => {
  it.each(CURRENT_FILTER_ELIGIBLE_CASES)('$name', ({ expectation, expected }) => {
    expect(currentFilterEligible(expectation)).toEqual(expected);
  });
});

describe('parseUiaResponseLine', () => {
  it('accepts ok:true and ok:false with a uia_ code from the first non-empty line', () => {
    for (const { stdout, expected } of RESPONSE_LINE_CASES) expect(parseUiaResponseLine(stdout)).toEqual(expected);
  });

  it('rejects empty output, non-JSON, arrays, missing or malformed codes', () => {
    for (const stdout of INVALID_RESPONSE_LINES) {
      expect(parseUiaResponseLine(stdout)).toBeNull();
    }
  });
});

describe('parseCandidates', () => {
  it('keeps the LineUia candidate fields and nulls non-integer counts', () => {
    expect(parseCandidates(RAW_CANDIDATES_INPUT)).toEqual(PARSED_CANDIDATES_EXPECTED);
  });

  it('returns null when the shape is wrong', () => {
    for (const value of MALFORMED_CANDIDATE_LISTS) {
      expect(parseCandidates(value)).toBeNull();
    }
  });
});

describe('decideCandidates', () => {
  it('opens only a single candidate whose name is certain', () => {
    expect(decideCandidates(DECIDE_OPEN_CANDIDATE_CASE.candidates, WINDOW_NAME)).toEqual(DECIDE_OPEN_CANDIDATE_CASE.expected);
  });

  it('rejects none, several (same-name, including uncertain ones) and one uncertain name', () => {
    for (const { candidates, expected } of DECIDE_REJECT_CANDIDATE_CASES) {
      expect(decideCandidates(candidates, WINDOW_NAME)).toEqual(expected);
    }
  });
});

describe('createChatWindowFinder', () => {
  it('does not switch filters when background-only search fails', async () => {
    const commands: Array<{ command: string; params: Record<string, unknown> }> = [];
    const client: UiaClient = { request(command, params) {
      commands.push({ command, params });
      return Promise.resolve({ ok: false, code: 'uia_search_no_result' });
    } };
    const found = await createChatWindowFinder(client, FINDER_CONFIG).find(WINDOW_NAME, signal, undefined, { backgroundOnly: true });
    expect(found).toMatchObject({ ok: false, code: 'chat_window_find_failed' });
    expect(commands.map((request) => request.command)).toEqual(['find_chat']);
    expect(commands[0]?.params.search).toBe(true);
  });

  it('re-searches an offscreen current-list candidate without invoking it', async () => {
    const opened: Record<string, unknown>[] = [];
    const client: UiaClient = { request(command, params) {
      if (command === 'read_messages') return Promise.resolve({ ok: false, code: 'uia_message_chat_not_found' });
      if (command === 'find_chat') return Promise.resolve(FINDER_OPEN_TABLE.find_chat as Awaited<ReturnType<UiaClient['request']>>);
      if (command === 'open_chat') {
        opened.push(params);
        return Promise.resolve(params.search === true ? FINDER_OPEN_TABLE.open_chat as Awaited<ReturnType<UiaClient['request']>>
          : { ok: false, code: 'uia_background_unavailable' });
      }
      return Promise.resolve({ ok: false, code: 'uia_command_unknown' });
    } };
    const result = await createChatWindowFinder(client, FINDER_CONFIG).find(WINDOW_NAME, signal,
      { ...WINDOW_EXPECTATION, others: [] }, { backgroundOnly: true });
    expect(result).toEqual(FINDER_OPEN_EXPECTED);
    expect(opened.map((params) => [params.currentFilter, params.search, params.backgroundOnly]))
      .toEqual([[true, undefined, true], [undefined, true, true]]);
  });
  it('opens the single candidate and returns window, title match and chat kind', async () => {
    expect(await find(FINDER_OPEN_TABLE)).toEqual(FINDER_OPEN_EXPECTED);
  });

  it.each(FINDER_SEARCH_CASES)('uses the chat-list search box, or the filter switch when search fails: $name', async ({ table }) => {
    expect(await find(table)).toEqual(FINDER_OPEN_EXPECTED);
  });

  it.each(FINDER_SEARCH_FIRST_CASES)('goes straight to the search box when searchFirst is $searchFirst', async ({ searchFirst, expected, routes }) => {
    const finder = createChatWindowFinder(tableClient(FINDER_SEARCH_FIRST_TABLE), FINDER_CONFIG);
    const seen: string[] = [];
    expect(await finder.find(WINDOW_NAME, signal, { ...WINDOW_EXPECTATION, others: [] }, { searchFirst, onRoute: (route) => seen.push(route) }))
      .toEqual(expected);
    expect(seen).toEqual(routes);
  });

  it.each(FINDER_SEARCH_CASES)('reports the route taken: $name', async ({ name, table }) => {
    const seen: unknown[] = [];
    await createChatWindowFinder(tableClient(table), FINDER_CONFIG)
      .find(WINDOW_NAME, signal, undefined, { onRoute: (route, detail) => seen.push([route, detail]) });
    expect(seen).toEqual(FINDER_SEARCH_ROUTES[name]);
  });

  it('reports open for an already-open chat whose messages match', async () => {
    const seen: string[] = [];
    await createChatWindowFinder(tableClient(CONTENT_ALREADY_OPEN_FAST_CASE.table), FINDER_CONFIG)
      .find(WINDOW_NAME, signal, CONTENT_ALREADY_OPEN_FAST_CASE.expectation, { onRoute: (route) => seen.push(route) });
    expect(seen).toEqual(FINDER_OPEN_ROUTES);
  });

  it('treats a preexisting matching window as already open', async () => {
    expect(await find(FINDER_PREEXISTING_TABLE)).toEqual(FINDER_PREEXISTING_EXPECTED);
  });

  it('rejects same-name candidates with the list and does not open', async () => {
    const result = await find(FINDER_AMBIGUOUS_TABLE);
    expect(result).toMatchObject(FINDER_AMBIGUOUS_EXPECTED);
    expect(result.ok === false && result.candidates?.map((c) => c.index)).toEqual(FINDER_AMBIGUOUS_INDEXES);
  });

  it('maps LineUia failures to chat_window codes with the lower code as cause', async () => {
    for (const { table, expected } of FINDER_FAILURE_CASES) {
      expect(await find(table)).toEqual(expected);
    }
  });
});

describe('createChatWindowFinder with message content (F3 同名聊天室)', () => {
  it('opens the candidate whose preview matches, then checks the message list', async () => {
    expect(await findWithContent(CONTENT_OPEN_CASE)).toEqual(CONTENT_OPEN_CASE.expected);
  });

  it('uses an already-open chat whose messages match without touching the chat list (0.1.12)', async () => {
    expect(await findWithContent(CONTENT_ALREADY_OPEN_FAST_CASE)).toEqual(CONTENT_ALREADY_OPEN_FAST_CASE.expected);
    expect(await findWithContent(CONTENT_ALREADY_OPEN_FAST_SINGLE_CASE)).toEqual(CONTENT_ALREADY_OPEN_FAST_SINGLE_CASE.expected);
  });

  it('passes the target chat type to find_chat and open_chat (T9.2)', async () => {
    expect(await findWithContent(CONTENT_CHAT_TYPE_CASE)).toEqual(CONTENT_CHAT_TYPE_CASE.expected);
  });

  it('does not open when the checked row now shows a different chat (rows swapped after find_chat)', async () => {
    expect(await findWithContent(CONTENT_SWAPPED_CASE)).toEqual(CONTENT_SWAPPED_CASE.expected);
  });

  it('does not count a message that the other same-name chat would show the same way', async () => {
    expect(await findWithContent(CONTENT_SHARED_MESSAGE_CASE)).toEqual(CONTENT_SHARED_MESSAGE_CASE.expected);
  });

  it('fails verification when no message in the opened chat matches', async () => {
    for (const c of CONTENT_VERIFY_FAILED_CASES) expect(await findWithContent(c)).toEqual(c.expected);
  });

  it('reports another same-name chat being open when the preexisting chat fails verification', async () => {
    for (const c of CONTENT_PREEXISTING_CASES) expect(await findWithContent(c)).toEqual(c.expected);
  });

  it('checks content even for a single listed candidate when the DB has other same-name chats', async () => {
    expect(await findWithContent(CONTENT_SINGLE_MISMATCH_CASE)).toEqual(CONTENT_SINGLE_MISMATCH_CASE.expected);
  });

  it('refuses when the target is not plain text, and never returns item names', async () => {
    const result = await findWithContent(CONTENT_UNVERIFIABLE_CASE);
    expect(result).toEqual(CONTENT_UNVERIFIABLE_CASE.expected);
    expect(JSON.stringify(result)).not.toContain(HIDDEN_PREVIEW_TEXT);
  });

  it.each(MESSAGE_OPEN_CASES)('falls back to the message search when previews cannot tell (0.1.44): $name', async (c) => {
    expect(await findWithContent(c)).toEqual(c.expected);
  });

  it('returns no candidates for a specific chat even on the single-candidate path', async () => {
    expect(await findWithContent(CONTENT_NAME_UNCERTAIN_CASE)).toEqual(CONTENT_NAME_UNCERTAIN_CASE.expected);
  });
});

describe('createUiaClient with LineUia.exe --pure', () => {
  it('sends one request line and returns the response', async () => {
    expect(existsSync(LINE_UIA_EXE)).toBe(EXPECTED_LINE_UIA_EXE_EXISTS);
    const client = createUiaClient({ resourceRoot: LINE_UIA_RESOURCE_ROOT, extraArgs: PURE_CLIENT_ARGS, timeoutMs: PURE_CLIENT_TIMEOUT_MS });
    for (const { params, expected } of PURE_CLIENT_CASES) {
      expect(await client.request(CHECK_VERSION_COMMAND, params, signal)).toEqual(expected);
    }
  });

  it('returns uia_client_resource_invalid for a missing resource folder and uia_client_aborted for an aborted signal', async () => {
    const missing = createUiaClient({ resourceRoot: MISSING_RESOURCE_ROOT, timeoutMs: PURE_CLIENT_TIMEOUT_MS });
    expect(await missing.request(CHECK_VERSION_COMMAND, MISSING_RESOURCE_PARAMS, signal)).toEqual(MISSING_RESOURCE_EXPECTED);
    const aborted = new AbortController();
    aborted.abort();
    expect(await missing.request(CHECK_VERSION_COMMAND, ABORTED_PARAMS, aborted.signal)).toEqual(ABORTED_EXPECTED);
  });
});
