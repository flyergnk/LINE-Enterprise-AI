// The send mark of the official LINE path (official-line-control.md, Log). Before the UIA action of an item the dispatcher writes the expectation
// of that item to the database (table official_line_send_expectations): send id, account, chat, kind, the SHA-256 of a text, the job and the caller.
// The external monitor ingest matches the stored message to the earliest fitting row (packages/database official-line-send-mark.ts).
// The text is never stored or logged: only its SHA-256 goes to the row. The store is an interface; the hash function comes from the database package.
import { randomUUID } from 'node:crypto';
import { officialLineSendTextHash } from '@line-agent/database';
import type { OfficialLineChatType, OfficialLineOrigin } from '../types.js';

export type SendExpectationKind = 'text' | 'image' | 'file';

/** A row as the store writes it. There is no field for the text. */
export interface SendExpectationRow {
  sendId: string;
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  kind: SendExpectationKind;
  /** SHA-256 (hex) of the text; null for an image or a file. */
  contentSha256: string | null;
  jobId: string | null;
  principalId: string;
  origin: OfficialLineOrigin;
}

/** The write contract (OfficialLineControlRepository satisfies it). */
export interface SendExpectationStore {
  insertSendExpectation(row: SendExpectationRow): Promise<void>;
  settleSendExpectation(sendId: string, outcome: 'sent' | 'unknown' | 'failed'): Promise<void>;
}

export interface SendExpectationInput {
  accountId: string;
  chatType: OfficialLineChatType;
  chatId: string;
  kind: SendExpectationKind;
  /** The text as the message list shows it after the send (mentions expanded). Only for a text item. */
  text?: string;
  jobId: string | null;
  principalId: string;
  origin: OfficialLineOrigin;
}

export interface SendExpectationHandle {
  readonly sendId: string;
  /** Writes the result of the item. A lost write is harmless: a row without an outcome still matches. */
  settle(state: 'sent' | 'unknown' | 'failed'): Promise<void>;
}

export interface SendExpectations {
  /**
   * Writes the row before the UIA action. A failed write throws: the item must not start without its mark (a sent message without a mark could
   * start the job that sent it). The error carries the code of the layer below.
   */
  register(input: SendExpectationInput): Promise<SendExpectationHandle>;
}

/** The one hash function of the send mark: the ingest hashes the stored text with the same function (packages/database official-line-send-mark.ts). */
export const sendTextHash = officialLineSendTextHash;

export function createSendExpectations(store: SendExpectationStore, newId: () => string = () => randomUUID()): SendExpectations {
  return {
    async register(input) {
      const sendId = newId();
      await store.insertSendExpectation({ sendId, accountId: input.accountId, chatType: input.chatType, chatId: input.chatId, kind: input.kind,
        contentSha256: input.kind === 'text' && input.text !== undefined ? sendTextHash(input.text) : null,
        jobId: input.jobId, principalId: input.principalId, origin: input.origin });
      return {
        sendId,
        async settle(state) { try { await store.settleSendExpectation(sendId, state); } catch { /* the row still matches without an outcome */ } },
      };
    },
  };
}
