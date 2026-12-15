// T5.2 F3〈同名聊天室〉：用訊息內容確認同名聊天室。給定假的清單項目 Name、訊息 Name 與 DB 預期值，斷言判斷結果。
import { describe, expect, it } from 'vitest';
import {
  collectPlainTexts,
  decideByContent,
  expectedMessageNames,
  formatDateLabel,
  formatTimeLabel,
  messageSearchQuery,
  parsePreview,
  previewExpectation,
  recentTextMessages,
  verifyMessages,
  type StoredMessage,
} from '../index.js';
import { FAKE_CONTENT_FORMAT as F } from '../test-fixtures/uia.js';
import {
  COLLECT_ENOUGH_CASE,
  COLLECT_PAGE_LIMIT_CASE,
  COLLECT_RUN_OUT_CASE,
  CONTENT_TITLE,
  DATE_LABEL_CASE,
  DECIDE_AMBIGUOUS_CASE,
  DECIDE_GROUP_FLAG_CASES,
  DECIDE_MISMATCH_CASES,
  DECIDE_OPEN_CASES,
  DECIDE_UNVERIFIABLE_CASE,
  EXPECTED_NAMES_CASES,
  NO_PREVIEW_EXPECTED,
  NO_PREVIEW_NAMES,
  PREVIEW_CASES,
  PREVIEW_EXPECTATION_CASES,
  RECENT_TEXT_CASE,
  TIME_LABEL_CASES,
  UNPARSABLE_PREVIEW_NAMES,
  VERIFY_MATCH_CASES,
  VERIFY_SAME_NAME_CASES,
  MESSAGE_QUERY_CASES,
  type CollectCase,
  type DecideCase,
} from '../test-fixtures/uia-chat-content-data.js';

describe('formatDateLabel and formatTimeLabel (local time)', () => {
  it('writes the date as YYYY年M月D日 and the time as 上午|下午 H:MM', () => {
    expect(formatDateLabel(DATE_LABEL_CASE.iso)).toBe(DATE_LABEL_CASE.label);
    for (const { iso, label } of TIME_LABEL_CASES) expect(formatTimeLabel(iso, F)).toBe(label);
  });
});

describe('parsePreview', () => {
  it('reads no preview for a chat with no messages', () => {
    for (const name of NO_PREVIEW_NAMES) expect(parsePreview(name, CONTENT_TITLE, F)).toEqual(NO_PREVIEW_EXPECTED);
  });

  it('strips the name and the date, keeping every way to strip unread and member fields', () => {
    for (const { name, expected } of PREVIEW_CASES) expect(parsePreview(name, CONTENT_TITLE, F)).toEqual(expected);
  });

  it('returns null for another name, an unknown date format, or a single field that is not a member count', () => {
    for (const name of UNPARSABLE_PREVIEW_NAMES) expect(parsePreview(name, CONTENT_TITLE, F)).toBeNull();
  });
});

describe('collectPlainTexts (paged DB rows, newest first)', () => {
  // 假的分頁資料：每列 key 是它在整體中的位置；readPage(after) 回傳 after 之後的 pageSize 列。
  const pages = (rows: StoredMessage[], pageSize: number) => (after: number | undefined) =>
    rows.map((record, key) => ({ record, key })).slice(after === undefined ? 0 : after + 1).slice(0, pageSize);
  const collect = (c: CollectCase) => collectPlainTexts(pages(c.rows, c.pageSize), c.count, c.pageSize, c.maxPages);

  it('skips recalled texts and pages back until it has enough plain texts', () => {
    expect(collect(COLLECT_ENOUGH_CASE)).toEqual(COLLECT_ENOUGH_CASE.expected);
  });

  it('is complete when the rows run out, and incomplete when the page limit is reached first', () => {
    expect(collect(COLLECT_RUN_OUT_CASE)).toMatchObject(COLLECT_RUN_OUT_CASE.expected);
    expect(collect(COLLECT_PAGE_LIMIT_CASE)).toEqual(COLLECT_PAGE_LIMIT_CASE.expected);
  });
});

describe('previewExpectation and recentTextMessages (DB rows, newest first)', () => {
  it('uses the newest non-system message only when it is plain text', () => {
    for (const { rows, expected } of PREVIEW_EXPECTATION_CASES) expect(previewExpectation(rows)).toEqual(expected);
  });

  it('keeps plain text messages only, newest first, up to the limit', () => {
    expect(recentTextMessages(RECENT_TEXT_CASE.rows, RECENT_TEXT_CASE.limit)).toEqual(RECENT_TEXT_CASE.expected);
  });
});

describe('decideByContent (before opening)', () => {
  const decide = (c: DecideCase) => decideByContent(c.candidates, CONTENT_TITLE, c.expectation, F);

  it('opens the only candidate whose preview and date match the target', () => {
    for (const c of DECIDE_OPEN_CASES) expect(decide(c)).toEqual(c.expected);
  });

  it('refuses when the target is not plain text', () => {
    expect(decide(DECIDE_UNVERIFIABLE_CASE)).toEqual(DECIDE_UNVERIFIABLE_CASE.expected);
  });

  it('refuses when no candidate, or more than one, matches, or the date differs', () => {
    for (const c of DECIDE_MISMATCH_CASES) expect(decide(c)).toEqual(c.expected);
  });

  it('refuses when another same-name chat could also explain the matching preview', () => {
    expect(decide(DECIDE_AMBIGUOUS_CASE)).toEqual(DECIDE_AMBIGUOUS_CASE.expected);
  });

  it('separates a direct chat from a same-name group with the same preview by the group flag', () => {
    for (const c of DECIDE_GROUP_FLAG_CASES) expect(decide(c)).toEqual(c.expected);
  });
});

describe('expectedMessageNames and verifyMessages (after opening)', () => {
  it('builds the exact Names LINE shows for the other side and for own messages', () => {
    for (const { message, expected } of EXPECTED_NAMES_CASES) expect(expectedMessageNames(message, F)).toEqual(expected);
  });

  it('passes when at least one message matches exactly', () => {
    for (const { names, expectation, expected } of VERIFY_MATCH_CASES) expect(verifyMessages(names, expectation, F)).toBe(expected);
  });

  it('ignores a match that another same-name chat would also show', () => {
    for (const { names, expectation, expected } of VERIFY_SAME_NAME_CASES) expect(verifyMessages(names, expectation, F)).toBe(expected);
  });
});

describe('messageSearchQuery (0.1.44)', () => {
  it.each(MESSAGE_QUERY_CASES)('$name', ({ expectation, expected }) => {
    expect(messageSearchQuery(expectation)).toEqual(expected);
  });
});
