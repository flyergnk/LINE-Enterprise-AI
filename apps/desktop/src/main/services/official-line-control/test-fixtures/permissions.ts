// T3.2 權限測試的假資料：假聊天室、假設定、假工具。不含任何真實聊天內容。
import type { ChatTarget } from '../types.js';

export const FAKE_ACCOUNT_ID = 'acc-fake-admin';
export const FAKE_DIRECT: ChatTarget = { accountId: FAKE_ACCOUNT_ID, chatType: 'direct', chatId: 'u-fake-direct-0001' };
export const FAKE_GROUP: ChatTarget = { accountId: FAKE_ACCOUNT_ID, chatType: 'group', chatId: 'c-fake-group-0001' };
export const FAKE_ROOM: ChatTarget = { accountId: FAKE_ACCOUNT_ID, chatType: 'room', chatId: 'r-fake-room-0001' };
export const FAKE_COMMUNITY: ChatTarget = { accountId: FAKE_ACCOUNT_ID, chatType: 'community', chatId: 'm-fake-community-0001' };
export const FAKE_THREAD: ChatTarget = { accountId: FAKE_ACCOUNT_ID, chatType: 'thread', chatId: 't-fake-thread-0001' };
