// T5.3 狀態檢查、文字輸入、送出動作、結果檢查：給定 LineUia 回應（假資料），斷言元件的輸出。
// UiaClient 是資料介面，這裡用固定的回應表（指令 → 回應），不模擬程序或時間（ASTRA_REVIEW §2.5）。
// 參數有沒有照傳，用「依參數決定回應」的資料表檢查（參數對才回成功），不記錄呼叫。
import { describe, expect, it } from 'vitest';
import {
  createFileDialogSender,
  createImagePaster,
  createResultChecker,
  createSendAction,
  createStateChecker,
  enterMayHaveSent,
  fileMayHaveSent,
  restoreResultOf,
  type UiaClient,
} from './index.js';
import {
  RESTORE_RESULT_CASES,
  ENTER_MAY_HAVE_SENT_CASES,
  ENTER_NOT_SENT_CASES,
  ENTER_NOT_SENT_CAUSE,
  ENTER_OK_CASES,
  FILE_DIALOG_CONFIG,
  FILE_FAILURE_CASES,
  FILE_NOT_SENT_CAUSE,
  FILE_OK_ENTRY,
  FILE_OK_EXPECTED,
  FILL_FAILURE_CASES,
  FILL_OK_ENTRY,
  FILL_OK_EXPECTED,
  IMAGE_ENTER_ENTRY,
  IMAGE_ENTER_EXPECTED,
  IMAGE_PASTE_CONFIG,
  MEDIA_BEFORE,
  MEDIA_RESULT_CASES,
  MEDIA_RESULT_CONFIG,
  MISSING_TABLE_RESPONSE,
  PASTE_FAILURE_CASES,
  PASTE_OK_ENTRY,
  PASTE_OK_EXPECTED,
  PASTE_BACKGROUND_EXPECTED,
  PASTE_BACKGROUND_RESPONSE,
  RESULT_BEFORE,
  RESULT_CONFIG,
  RESULT_DECIDED_CASES,
  RESULT_FAILURE_CASES,
  SEND_ACTION_CONFIG,
  SEND_FILE_PATH,
  SEND_IMAGE_PATH,
  SEND_NAME,
  SEND_TEXT,
  SPAWN_FAILED,
  SPAWN_FAILED_ACTION_EXPECTED,
  SPAWN_FAILED_RESULT_BEFORE,
  SPAWN_FAILED_RESULT_EXPECTED,
  SPAWN_FAILED_STATE_EXPECTED,
  STATE_BAD_EXPECTED,
  STATE_BAD_RESPONSE,
  STATE_FAILURE_CASES,
  STATE_OK_ENTRY,
  STATE_OK_EXPECTED,
  EXPECTED_ENTER_NOT_SENT_MAY_HAVE_SENT,
  EXPECTED_FILE_NOT_SENT_MAY_HAVE_SENT,
  type SendTableEntry,
} from './test-fixtures/uia-send-data.js';

const signal = new AbortController().signal;

it('passes community type through every send command and requires background text input', async () => {
  const requests: Array<{ command: string; params: Record<string, unknown> }> = [];
  const client: UiaClient = {
    request(command, params) {
      requests.push({ command, params });
      return Promise.resolve({ ok: false, code: 'uia_state_chat_not_found' });
    },
  };
  const action = createSendAction(client, SEND_ACTION_CONFIG);
  const result = createResultChecker(client, RESULT_CONFIG, MEDIA_RESULT_CONFIG);
  await createStateChecker(client).check(SEND_NAME, signal, 'community');
  await action.fillText(SEND_NAME, SEND_TEXT, signal, undefined, 'community');
  await action.pressEnter(SEND_NAME, SEND_TEXT, signal, undefined, 'community');
  await action.pressImageEnter(SEND_NAME, signal, undefined, 'community');
  await result.check(SEND_NAME, SEND_TEXT, RESULT_BEFORE, signal, undefined, 'community');
  await result.checkMedia(SEND_NAME, 'image', MEDIA_BEFORE, signal, 'community');
  await createImagePaster(client, IMAGE_PASTE_CONFIG).pasteImage(SEND_NAME, SEND_IMAGE_PATH, signal, 'community');
  await createFileDialogSender(client, FILE_DIALOG_CONFIG).sendFile(SEND_NAME, SEND_FILE_PATH, signal, 'community');
  expect(requests.map((request) => request.command)).toEqual([
    'check_state', 'set_text', 'send_enter', 'send_enter', 'check_result', 'check_result', 'paste_image', 'send_file',
  ]);
  expect(requests.every((request) => request.params.chatType === 'community')).toBe(true);
  expect(requests.find((request) => request.command === 'set_text')?.params.backgroundOnly).toBe(true);
});

function tableClient(table: Record<string, SendTableEntry>): UiaClient {
  return {
    request(command, params) {
      const entry = table[command];
      return Promise.resolve(entry === undefined ? MISSING_TABLE_RESPONSE : typeof entry === 'function' ? entry(params) : entry);
    },
  };
}

describe('state check', () => {
  it('passes when the input is empty and reports where the chat is and the focus', async () => {
    const client = tableClient({ check_state: STATE_OK_ENTRY });
    expect(await createStateChecker(client).check(SEND_NAME, signal)).toEqual(STATE_OK_EXPECTED);
  });

  it('maps a draft, the wrong tab and a missing chat to its own codes and keeps the cause', async () => {
    for (const { response, expected } of STATE_FAILURE_CASES) {
      expect(await createStateChecker(tableClient({ check_state: response })).check(SEND_NAME, signal)).toEqual(expected);
    }
  });

  it('keeps the whole code chain when LineUia cannot start', async () => {
    expect(await createStateChecker(tableClient({ check_state: SPAWN_FAILED })).check(SEND_NAME, signal)).toEqual(SPAWN_FAILED_STATE_EXPECTED);
    expect(await createResultChecker(tableClient({ check_result: SPAWN_FAILED }), RESULT_CONFIG, MEDIA_RESULT_CONFIG)
      .check(SEND_NAME, SEND_TEXT, SPAWN_FAILED_RESULT_BEFORE, signal))
      .toMatchObject(SPAWN_FAILED_RESULT_EXPECTED);
    const action = createSendAction(tableClient({ set_text: SPAWN_FAILED, send_enter: SPAWN_FAILED }), SEND_ACTION_CONFIG);
    expect(await action.fillText(SEND_NAME, SEND_TEXT, signal)).toMatchObject(SPAWN_FAILED_ACTION_EXPECTED);
    expect(await action.pressEnter(SEND_NAME, SEND_TEXT, signal)).toMatchObject(SPAWN_FAILED_ACTION_EXPECTED);
  });

  it('rejects a success response without the window or focus fields', async () => {
    const client = tableClient({ check_state: STATE_BAD_RESPONSE });
    expect(await createStateChecker(client).check(SEND_NAME, signal)).toEqual(STATE_BAD_EXPECTED);
  });
});

describe('text input', () => {
  const action = (table: Record<string, SendTableEntry>) => createSendAction(tableClient(table), SEND_ACTION_CONFIG);

  it('fills the text with the configured limits', async () => {
    expect(await action({ set_text: FILL_OK_ENTRY }).fillText(SEND_NAME, SEND_TEXT, signal)).toEqual(FILL_OK_EXPECTED);
  });

  it('refuses a draft without touching it, and reports whether a mismatched fill was cleared', async () => {
    for (const { response, expected } of FILL_FAILURE_CASES) {
      expect(await action({ set_text: response }).fillText(SEND_NAME, SEND_TEXT, signal)).toEqual(expected);
    }
  });
});

describe('foreground restore result', () => {
  it('keeps the decision and method, and turns failures into a code', () => {
    expect(RESTORE_RESULT_CASES.map((c) => restoreResultOf(c.response))).toEqual(RESTORE_RESULT_CASES.map((c) => c.expected));
  });
});

describe('send action (Enter)', () => {
  const action = (entry: SendTableEntry) => createSendAction(tableClient({ send_enter: entry }), SEND_ACTION_CONFIG);

  it('returns the message list before the key, including an empty list', async () => {
    for (const { response, expected } of ENTER_OK_CASES) {
      expect(await action(response).pressEnter(SEND_NAME, SEND_TEXT, signal)).toEqual(expected);
    }
  });

  it('says the key was not sent when LineUia refused before sending', async () => {
    for (const { response, expected } of ENTER_NOT_SENT_CASES) {
      expect(await action(response).pressEnter(SEND_NAME, SEND_TEXT, signal)).toEqual(expected);
    }
  });

  it('says the key may have been sent when the LineUia answer was lost or malformed', async () => {
    for (const { response, expected } of ENTER_MAY_HAVE_SENT_CASES) {
      expect(await action(response).pressEnter(SEND_NAME, SEND_TEXT, signal)).toEqual(expected);
    }
    expect(enterMayHaveSent(ENTER_NOT_SENT_CAUSE)).toBe(EXPECTED_ENTER_NOT_SENT_MAY_HAVE_SENT);
  });
});

describe('result check', () => {
  const checker = (entry: SendTableEntry) => createResultChecker(tableClient({ check_result: entry }), RESULT_CONFIG, MEDIA_RESULT_CONFIG);

  it('passes the text, the snapshot and the limits, and returns the decided result', async () => {
    for (const { entry, expected } of RESULT_DECIDED_CASES) {
      expect(await checker(entry).check(SEND_NAME, SEND_TEXT, RESULT_BEFORE, signal)).toEqual(expected);
    }
  });

  it('reports a failed check or a malformed answer with its own code', async () => {
    for (const { response, expected } of RESULT_FAILURE_CASES) {
      expect(await checker(response).check(SEND_NAME, SEND_TEXT, RESULT_BEFORE, signal)).toEqual(expected);
    }
  });

  it('checks an image or a file with its own alert watch time and reports whether an alert was closed (T6.3)', async () => {
    for (const { entry, media, expected } of MEDIA_RESULT_CASES) {
      expect(await checker(entry).checkMedia(SEND_NAME, media, MEDIA_BEFORE, signal)).toEqual(expected);
    }
  });
});

describe('image paste (T6.3)', () => {
  const paster = (entry: SendTableEntry) => createImagePaster(tableClient({ paste_image: entry }), IMAGE_PASTE_CONFIG);

  it('passes the path and limits, and reports whether the clipboard was restored', async () => {
    expect(await paster(PASTE_OK_ENTRY).pasteImage(SEND_NAME, SEND_IMAGE_PATH, signal)).toEqual(PASTE_OK_EXPECTED);
  });

  it('reports a background paste without an input gate', async () => {
    expect(await paster(PASTE_BACKGROUND_RESPONSE).pasteImage(SEND_NAME, SEND_IMAGE_PATH, signal)).toEqual(PASTE_BACKGROUND_EXPECTED);
  });

  it('maps each LineUia failure to its own code and keeps the cause and whether the draft was cleared', async () => {
    for (const { response, expected } of PASTE_FAILURE_CASES) {
      expect(await paster(response).pasteImage(SEND_NAME, SEND_IMAGE_PATH, signal)).toEqual(expected);
    }
  });

  it('presses Enter on an image draft without a text', async () => {
    expect(await createSendAction(tableClient({ send_enter: IMAGE_ENTER_ENTRY }), SEND_ACTION_CONFIG).pressImageEnter(SEND_NAME, signal))
      .toEqual(IMAGE_ENTER_EXPECTED);
  });
});

describe('file dialog (T6.3)', () => {
  const sender = (entry: SendTableEntry) => createFileDialogSender(tableClient({ send_file: entry }), FILE_DIALOG_CONFIG);

  it('passes the path and limits, and returns the message list before Open', async () => {
    expect(await sender(FILE_OK_ENTRY).sendFile(SEND_NAME, SEND_FILE_PATH, signal)).toEqual(FILE_OK_EXPECTED);
  });

  it('says a file was not sent when a check failed before Open, and may have been sent otherwise', async () => {
    for (const { response, expected } of FILE_FAILURE_CASES) {
      expect(await sender(response).sendFile(SEND_NAME, SEND_FILE_PATH, signal)).toEqual(expected);
    }
    expect(fileMayHaveSent(FILE_NOT_SENT_CAUSE)).toBe(EXPECTED_FILE_NOT_SENT_MAY_HAVE_SENT);
  });
});
