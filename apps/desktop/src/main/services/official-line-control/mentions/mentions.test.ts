// Ports of LineBridge tests/unit/mention.test.ts (the resolve and plan cases).
import { describe, expect, it } from 'vitest';
import { PLAN_CASES, RESOLVE_CASES, RESOLVE_SELF } from '../test-fixtures/mention-data.js';
import { planMentions, resolveAgentMentions } from './mentions.js';

describe('resolveAgentMentions (port of mention.test.ts)', () => {
  it.each(RESOLVE_CASES)('$text', (c) => {
    const mentions = resolveAgentMentions(c.text, c.candidates, RESOLVE_SELF, c.chatType);
    expect(mentions.map((m) => ({ slice: c.text.slice(m.start, m.end), userId: m.userId }))).toEqual(c.expected);
  });
});

describe('planMentions (port of mention.test.ts)', () => {
  it.each(PLAN_CASES)('$text ($chatType)', (c) => {
    expect(planMentions(c.text, c.candidates, null, c.chatType)).toEqual(c.expected);
  });
});
