// T5.1 LineUia.exe 的 JSON 契約：給定請求行（假資料），斷言回應行。
// 執行建置好的 dist/line-uia/v1/LineUia.exe（npm run build:native:line-uia）。--pure 模式只跑純函式（請求解析、
// 清單項目 Name 解析、標題比對、版本白名單判斷），不找 LINE 程序、不碰 UIA。
// 一般模式只送「參數或指令不對」的請求：這些在找 LINE 之前就回應，不會讀取 LINE（ASTRA_REVIEW §2.5）。
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  EXPECTED_WHITELIST_INVALID_RESPONSES,
  LINE_UIA_EXE,
  OTHER_VERSION_WHITELIST,
  invalidChatTypeWhitelists,
  invalidNameWhitelists,
  REAL_WHITELIST,
} from './test-fixtures/uia.js';
import {
  ARGUMENT_CHECK_CASE,
  BEFORE_OPEN_ALLOW_CASE,
  BEFORE_OPEN_PREEXISTING_CASE,
  BEFORE_OPEN_UNKNOWN_CASE,
  CHAT_ITEM_CONTRACT_CASES,
  CHAT_KIND_CASE,
  CHAT_KIND_INVALID_CASE,
  CHAT_TYPE_INVALID_CASE,
  CHAT_TYPE_ITEM_CONTRACT_CASES,
  CHECK_MEASURED_SUPPORTED,
  CHECK_MEASURED_VERSION,
  DECIDE_LINE_AMBIGUOUS_CASE,
  DECIDE_LINE_MALFORMED_CASE,
  DECIDE_LINE_SAME_CASE,
  DECIDE_LINE_UNREADABLE_CASE,
  ECHO_ID_CASE,
  ERROR_CODES_EXPECTED,
  ERROR_CODES_REQUEST,
  INVALID_WHITELIST_FILE,
  INVALID_WHITELIST_JSON,
  invalidNamesWhitelistFile,
  MALFORMED_REQUEST_CASE,
  MEDIA_ALERT_CASE,
  MEDIA_INCOMPLETE_CASE,
  MEDIA_INSERTED_CASE,
  MEDIA_DATE_SEPARATOR_CASE,
  SEND_DATE_SEPARATOR_CASE,
  MEDIA_INVALID_CASE,
  MEDIA_NOT_INSERTED_CASE,
  MEDIA_SENT_CASE,
  MEDIA_TIMEOUT_CASE,
  MISSING_ARGUMENT_CASE,
  MISSING_WHITELIST_FILE,
  OPENED_ACCEPT_CASE,
  OPENED_AMBIGUOUS_CASE,
  OPENED_IGNORE_CASE,
  OPENED_KIND_MISMATCH_CASE,
  OPENED_MALFORMED_CASE,
  OPENED_WAIT_CASE,
  OTHER_WHITELIST_EXPECTED,
  SCRATCH_PREFIX,
  INPUT_GATE_CASE,
  INPUT_GATE_INVALID_CASE,
  RESTORE_CASE,
  SUBSEQUENCE_CASE,
  OCR_NAME_CASE, SEARCH_BOX_TEXT_CASE,
  USER_INPUT_CASE,
  SEARCH_RANGE_CASE,
  MESSAGE_RANGE_CASE,
  SEND_FAILED_CASE,
  SEND_INCOMING_CASE,
  SEND_INVALID_CASE,
  SEND_KEEP_POLLING_CASE,
  SEND_LIST_UNCHANGED_CASE,
  SEND_NOT_OWN_SUFFIX_CASE,
  SEND_OWN_SUFFIX_CASE,
  SEND_SENT_CASE,
  SEND_TIMEOUT_UNKNOWN_CASE,
  TITLE_MATCH_CASE,
  UNKNOWN_COMMAND_CASE,
  UNKNOWN_STARTUP_ARGS,
  UNKNOWN_STARTUP_EXPECTED,
  UNKNOWN_STARTUP_STATUS,
  UNKNOWN_VERSION_CASE,
  UNKNOWN_VERSION_PARSE_CASE,
  VERSION_REQUEST,
  WHITELIST_INVALID_EXPECTED,
  WHITELIST_UNREADABLE_EXPECTED,
  type ContractCase,
  EXPECTED_EXIT_OK,
  NO_REQUEST_LINES,
  pureArgs,
  whitelistArgs,
} from './test-fixtures/uia-line-uia-data.js';
import { DELETE_PURE_EXPECTED, DELETE_PURE_REQUESTS } from './test-fixtures/delete-message-data.js';
import { MENTION_PURE_EXPECTED, MENTION_PURE_REQUESTS } from './test-fixtures/mention-data.js';

type Response = Record<string, unknown>;

function run(lines: string[], args: string[]): { status: number | null; responses: Response[] } {
  const result = spawnSync(LINE_UIA_EXE, args, { input: lines.join('\n') + '\n', encoding: 'utf8', timeout: 20_000 });
  const responses = result.stdout
    .split('\n')
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as Response);
  return { status: result.status, responses };
}

function pure(requests: (object | string)[], whitelist = REAL_WHITELIST): Response[] {
  const lines = requests.map((r) => (typeof r === 'string' ? r : JSON.stringify(r)));
  const { status, responses } = run(lines, pureArgs(whitelist));
  expect(status).toBe(EXPECTED_EXIT_OK);
  return responses;
}

/** 送出案例的請求，斷言回應行等於預期。 */
function expectPure(c: ContractCase, whitelist = REAL_WHITELIST): void {
  expect(pure(c.requests, whitelist)).toEqual(c.expected);
}

/** 送出案例的請求，斷言每行回應的 code 等於預期。 */
function expectPureCodes(c: ContractCase): void {
  expect(pure(c.requests).map((r) => r.code)).toEqual(c.expected);
}

let scratch = '';
let invalidWhitelist = '';

beforeAll(() => {
  if (!existsSync(LINE_UIA_EXE)) throw new Error(`LineUia.exe not built: run npm run build:native:line-uia (${LINE_UIA_EXE})`);
  scratch = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX));
  invalidWhitelist = join(scratch, INVALID_WHITELIST_FILE);
  writeFileSync(invalidWhitelist, INVALID_WHITELIST_JSON);
});

afterAll(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true });
});

describe('version whitelist decision', () => {
  it('selects the exact profile of the measured LINE version listed in the real whitelist', () => {
    expect(pure([CHECK_MEASURED_VERSION])).toEqual(CHECK_MEASURED_SUPPORTED);
  });

  it('selects the newest measured profile that is lower for a newer version (measured false)', () => {
    expectPure(UNKNOWN_VERSION_CASE);
  });

  it('selects the oldest profile when no measured version is lower (measured false)', () => {
    expect(pure([CHECK_MEASURED_VERSION], OTHER_VERSION_WHITELIST)).toEqual(OTHER_WHITELIST_EXPECTED);
  });

  it('parsing and title matching also work with an unmeasured version', () => {
    expect(pure(UNKNOWN_VERSION_PARSE_CASE.requests).map((r) => r.ok)).toEqual(UNKNOWN_VERSION_PARSE_CASE.expected);
  });

  it('reports an unreadable or invalid whitelist with its code', () => {
    expect(pure([CHECK_MEASURED_VERSION], join(scratch, MISSING_WHITELIST_FILE))).toEqual(WHITELIST_UNREADABLE_EXPECTED);
    expect(pure([CHECK_MEASURED_VERSION], invalidWhitelist)).toEqual(WHITELIST_INVALID_EXPECTED);
  });

  // T8.2：Name 清單（各語言）不合格時整份白名單不能用。
  it.each(invalidNameWhitelists(readFileSync(REAL_WHITELIST, 'utf8')))('refuses a whitelist with %s', (label, json) => {
    const file = join(scratch, invalidNamesWhitelistFile(label));
    writeFileSync(file, json);
    expect(pure([CHECK_MEASURED_VERSION], file)).toEqual(EXPECTED_WHITELIST_INVALID_RESPONSES);
  });

  // T9.2：聊天室種類區塊不合格時整份白名單不能用。
  it.each(invalidChatTypeWhitelists(readFileSync(REAL_WHITELIST, 'utf8')))('refuses a whitelist with %s', (label, json) => {
    const file = join(scratch, invalidNamesWhitelistFile(label));
    writeFileSync(file, json);
    expect(pure([CHECK_MEASURED_VERSION], file)).toEqual(EXPECTED_WHITELIST_INVALID_RESPONSES);
  });
});

describe('LINE process version decision', () => {
  it('returns the shared version when every LINE process has the same readable version', () => {
    expectPure(DECIDE_LINE_SAME_CASE);
  });

  it('refuses when any LINE process version is unreadable, even if the others are whitelisted', () => {
    expectPure(DECIDE_LINE_UNREADABLE_CASE);
  });

  it('refuses different versions and lists them', () => {
    expectPure(DECIDE_LINE_AMBIGUOUS_CASE);
  });

  it('reports no LINE process, and rejects a malformed versions list', () => {
    expectPure(DECIDE_LINE_MALFORMED_CASE);
  });
});

describe('chat list item name parsing', () => {
  for (const c of CHAT_ITEM_CONTRACT_CASES) {
    it(c.label, () => {
      expectPure(c);
    });
  }
});

describe('chat list item name parsing by the chat type the caller passes (T9.2)', () => {
  for (const c of CHAT_TYPE_ITEM_CONTRACT_CASES) {
    it(c.label, () => {
      expectPure(c);
    });
  }

  it('rejects a chat type the whitelist does not list, and a chat type that is not a string', () => {
    expectPure(CHAT_TYPE_INVALID_CASE);
  });
});

describe('current title matching', () => {
  it('matches exact titles and group titles with an N人 suffix only', () => {
    expectPure(TITLE_MATCH_CASE);
  });
});

describe('chat kind from the title bar call button', () => {
  it('maps the call button name to one_to_one, group or unknown', () => {
    expectPure(CHAT_KIND_CASE);
  });

  it('refuses an unknown version and a missing name', () => {
    expectPureCodes(CHAT_KIND_INVALID_CASE);
  });
});

describe('open_chat decision before Invoke over the already open chats', () => {
  it('allows Invoke when no chat is open or none matches', () => {
    expectPure(BEFORE_OPEN_ALLOW_CASE);
  });

  it('reports the already open chat whose title matches', () => {
    expectPure(BEFORE_OPEN_PREEXISTING_CASE);
  });

  it('refuses when an open chat title is unreadable, since it cannot be ruled out', () => {
    expectPure(BEFORE_OPEN_UNKNOWN_CASE);
  });
});

describe('open_chat decision over the open chats whose title matches', () => {
  it('accepts a single exact match whatever the chat kind, and a group suffix only for a group', () => {
    expectPure(OPENED_ACCEPT_CASE);
  });

  it('waits when nothing matches yet or the group call button is not shown yet', () => {
    expectPure(OPENED_WAIT_CASE);
  });

  it('refuses a 1:1 whose name ends with an N人 field', () => {
    expectPure(OPENED_KIND_MISMATCH_CASE);
  });

  it('refuses when more than one open chat matches, so another window cannot stand in for the candidate', () => {
    expectPure(OPENED_AMBIGUOUS_CASE);
  });

  it('ignores open chats that do not match, and does not decide while any open chat title is unreadable', () => {
    expectPure(OPENED_IGNORE_CASE);
  });

  it('rejects a malformed opened list', () => {
    expectPure(OPENED_MALFORMED_CASE);
  });
});

describe('send result decision for one poll of the input box and the message list', () => {
  it('reports sent when the input is empty and my text was appended as the last item', () => {
    expectPure(SEND_SENT_CASE);
  });

  // T8.2：英、日、韓文介面的時間欄與已讀欄。
  it('reports sent for my message with the time and read labels of every UI language', () => {
    expectPure(SEND_OWN_SUFFIX_CASE);
  });

  it('does not take other suffixes as a time or read label', () => {
    expectPure(SEND_NOT_OWN_SUFFIX_CASE);
  });

  it('does not take an incoming message that starts with the text as mine', () => {
    expectPure(SEND_INCOMING_CASE);
  });

  it('does not take a shrunk, scrolled or same-length list as a new item', () => {
    expectPure(SEND_LIST_UNCHANGED_CASE);
  });

  it('keeps polling before the time limit while the result is not clear', () => {
    expectPure(SEND_KEEP_POLLING_CASE);
  });

  it('reports failed at the time limit when the input still holds the text', () => {
    expectPure(SEND_FAILED_CASE);
  });

  it('takes a date separator plus the message (first message of a new day) as sent', () => {
    expectPure(SEND_DATE_SEPARATOR_CASE);
  });

  it('reports unknown at the time limit for any other state, and never sent when the list did not change', () => {
    expectPure(SEND_TIMEOUT_UNKNOWN_CASE);
  });

  it('rejects a text with a line break and a missing timedOut flag', () => {
    expectPure(SEND_INVALID_CASE);
  });
});

describe('image and file result decision for one poll (T6.3)', () => {
  it('reports sent only after the alert watch time, when the input is empty and one item was appended', () => {
    expectPure(MEDIA_SENT_CASE);
  });

  it('takes an item inserted before failed items that stay at the end of the list as sent (T6.3 real test)', () => {
    expectPure(MEDIA_INSERTED_CASE);
  });

  it('takes a date separator right before the new item (first item of a new day) as sent', () => {
    expectPure(MEDIA_DATE_SEPARATOR_CASE);
  });

  it('does not take a scrolled, replaced, older-loaded or two-item change as one inserted item', () => {
    expectPure(MEDIA_NOT_INSERTED_CASE);
  });

  it('does not take an incomplete snapshot (tail shorter than the list) as a match', () => {
    expectPure(MEDIA_INCOMPLETE_CASE);
  });

  it('reports failed as soon as a LINE alert was seen, even when an item was appended (oversize leaves a failed item)', () => {
    expectPure(MEDIA_ALERT_CASE);
  });

  it('reports failed at the time limit only for an image draft still in the input, and unknown otherwise', () => {
    expectPure(MEDIA_TIMEOUT_CASE);
  });

  it('rejects a missing or unknown media, a bad tail and missing flags', () => {
    expectPure(MEDIA_INVALID_CASE);
  });
});

describe('not disturbing the user (decide_input_gate, decide_restore)', () => {
  it('waits for idle, proceeds after idleMs, aborts on new input, and handles tick wrap', () => {
    expectPure(INPUT_GATE_CASE);
  });

  it('counts input as the user only when the cursor did not move', () => {
    expectPure(USER_INPUT_CASE);
  });

  it('finds the chats section of the chat-list search result', () => {
    expectPure(SEARCH_RANGE_CASE);
  });

  it('finds the messages section of the chat-list search result', () => {
    expectPure(MESSAGE_RANGE_CASE);
  });

  it('treats only a subsequence of the typed text as our own leftover (background clear)', () => {
    expectPure(SUBSEQUENCE_CASE);
  });

  it('types at most the first 20 UTF-16 characters into the chat-list search box without splitting an emoji', () => {
    expectPure(SEARCH_BOX_TEXT_CASE);
  });

  it('removes the spaces OCR puts between CJK characters and keeps the ones between Latin words', () => {
    expectPure(OCR_NAME_CASE);
  });

  it('rejects missing or out-of-range ticks and idleMs', () => {
    expectPure(INPUT_GATE_INVALID_CASE);
  });

  it('restores the foreground only when LINE still holds it and the previous window was not LINE', () => {
    expectPure(RESTORE_CASE);
  });
});

describe('request and response contract', () => {
  it('answers one JSON line per non-blank request and echoes the id', () => {
    expectPure(ECHO_ID_CASE);
  });

  it('rejects malformed requests with uia_request_invalid', () => {
    expectPure(MALFORMED_REQUEST_CASE);
  });

  it('rejects unknown commands, and UIA commands in pure mode', () => {
    expectPureCodes(UNKNOWN_COMMAND_CASE);
  });

  it('names the missing or invalid argument', () => {
    expectPure(MISSING_ARGUMENT_CASE);
  });

  it('lists every documented error code', () => {
    expect(pure([ERROR_CODES_REQUEST])).toEqual(ERROR_CODES_EXPECTED);
  });

  it('rejects an unknown startup argument with one JSON line and exit code 2', () => {
    const { status, responses } = run(NO_REQUEST_LINES, UNKNOWN_STARTUP_ARGS);
    expect(status).toBe(UNKNOWN_STARTUP_STATUS);
    expect(responses).toEqual(UNKNOWN_STARTUP_EXPECTED);
  });
});

describe('pure delete decisions (F3〈刪除訊息〉)', () => {
  it('matches the target ignoring the read label and checks the menu', () => {
    expect(pure(DELETE_PURE_REQUESTS)).toEqual(DELETE_PURE_EXPECTED);
  });
});

describe('pure mention input (F3〈標註〉)', () => {
  it('replaces each @name with U+FFFC and checks the result against the input value', () => {
    expect(pure(MENTION_PURE_REQUESTS)).toEqual(MENTION_PURE_EXPECTED);
  });
});

describe('UIA commands: checks that answer before LINE is looked up', () => {
  it('validates arguments before touching LINE', () => {
    const { status, responses } = run(ARGUMENT_CHECK_CASE.requests.map((r) => JSON.stringify(r)), whitelistArgs(REAL_WHITELIST));
    expect(status).toBe(EXPECTED_EXIT_OK);
    expect(responses).toEqual(ARGUMENT_CHECK_CASE.expected);
  });

  it('reports an unreadable whitelist before touching LINE', () => {
    const { responses } = run([JSON.stringify(VERSION_REQUEST)], whitelistArgs(join(scratch, MISSING_WHITELIST_FILE)));
    expect(responses).toEqual(WHITELIST_UNREADABLE_EXPECTED);
  });
});
