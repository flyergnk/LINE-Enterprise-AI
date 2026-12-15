// Ports of the "sendText (fill -> enter -> result)" and "sendMedia (image: paste -> enter -> result; file: dialog -> result)" cases of
// LineBridge tests/unit/send-to-target.test.ts. Fake UIA parts: the text or the path decides the result.
import { describe, expect, it } from 'vitest';
import { SEND_MEDIA_CASES, SEND_TEXT_CASES, mediaResponses, textResponses } from '../test-fixtures/send-items-data.js';
import { sendMedia, sendText, type SendMediaPorts, type SendTextPorts } from './send-steps.js';

const signal = new AbortController().signal;
const TITLE = 'Fake Group B';

const textPorts: SendTextPorts = {
  sendAction: {
    fillText: async (_title, text) => textResponses(text).fill,
    pressEnter: async (_title, text) => textResponses(text).enter,
  },
  resultChecker: { check: async (_title, text) => textResponses(text).check },
};

function mediaPorts(): SendMediaPorts {
  let current = '';
  return {
    imagePaster: { pasteImage: async (_title, path) => { current = path; return mediaResponses(path).paste; } },
    sendAction: { pressImageEnter: async () => mediaResponses(current).enter },
    fileSender: { sendFile: async (_title, path) => { current = path; return mediaResponses(path).dialog; } },
    resultChecker: { checkMedia: async () => mediaResponses(current).check },
  };
}

describe('sendText (port of the sendText cases)', () => {
  it('maps each component result to the item state', async () => {
    for (const [text, expected] of SEND_TEXT_CASES) expect(await sendText(textPorts, TITLE, text, signal)).toEqual(expected);
  });
});

describe('sendMedia (port of the sendMedia cases)', () => {
  it('maps each component result to the item state', async () => {
    for (const [path, media, expected] of SEND_MEDIA_CASES) expect(await sendMedia(mediaPorts(), TITLE, media, path, signal)).toEqual(expected);
  });
});
