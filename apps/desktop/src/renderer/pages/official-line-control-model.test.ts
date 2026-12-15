// Ports of the LineBridge dashboard-chats.test.ts pure-function cases and the countdown case of pending-send-card.test.ts.
import { describe, expect, it } from 'vitest';
import type { OfficialLineChatDto } from '@line-agent/contracts';
import { countdownText, filterChatsByKind, filterChatsByName, remainingSeconds, replaceChat } from './official-line-control-model.js';

const chat = (chatType: OfficialLineChatDto['chatType'], chatId: string, title: string): OfficialLineChatDto =>
  ({ chatType, chatId, title, level: 'read', levelIsDefault: true, unreadCount: 0, latestMessageAt: null, isAgentChat: false });
const CHATS = [chat('direct', 'd1', 'Amy'), chat('group', 'g1', 'Team Alpha'), chat('room', 'r1', 'amy room')];

describe('official LINE control page model', () => {
  it('filters by name (case ignored) and by kind, keeping the order', () => {
    expect(filterChatsByName(CHATS, ' AMY ').map((item) => item.chatId)).toEqual(['d1', 'r1']);
    expect(filterChatsByName(CHATS, '').length).toBe(3);
    expect(filterChatsByKind(CHATS, 'direct').map((item) => item.chatId)).toEqual(['d1']);
    expect(filterChatsByKind(CHATS, 'others').map((item) => item.chatId)).toEqual(['g1', 'r1']);
  });

  it('replaces one row in place', () => {
    const next = replaceChat(CHATS, { ...CHATS[1]!, level: 'auto', levelIsDefault: false });
    expect(next.map((item) => item.level)).toEqual(['read', 'auto', 'read']);
  });

  it('formats the countdown as m:ss and never goes below 0', () => {
    expect(countdownText(65)).toBe('1:05');
    expect(remainingSeconds(10_500, 10_000)).toBe(1);
    expect(remainingSeconds(9_000, 10_000)).toBe(0);
  });
});
