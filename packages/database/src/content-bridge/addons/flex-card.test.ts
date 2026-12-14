import { describe, expect, it, vi } from 'vitest';
import { MessageContentSchema } from '@line-agent/contracts';
import { bridgeLiveMessage, bridgeNativeEnvelope } from '../index.js';
import { plainEnvelope } from '../test-support.js';
import { projectFlexCards } from './flex-card.js';

function bubble(text: string) {
  return { type: 'bubble', header: { type: 'box', layout: 'vertical', contents: [
    { type: 'text', text: '寄送進度', weight: 'bold' },
  ] }, body: { type: 'box', layout: 'vertical', contents: [
    { type: 'box', layout: 'horizontal', contents: [{ type: 'text', text }] },
    { type: 'button', action: { type: 'uri', label: 'details', uri: 'https://example.org/' } },
  ] } };
}

function projections(flex: unknown, altText = '配送通知') {
  const contentMetadata = { ALT_TEXT: altText, FLEX_JSON: flex };
  return [17, 22].flatMap((contentType) => [
    bridgeLiveMessage({ raw: { revision: 1, message: { id: 'm', contentType, contentMetadata } } }),
    bridgeNativeEnvelope(plainEnvelope({ _id: 'm', _contentType: contentType, _contentMetadata: JSON.stringify(contentMetadata) })),
  ]);
}

const box = (...contents: unknown[]) => ({ type: 'box', layout: 'vertical', contents });

describe('Flex card projection', () => {
  it('projects text and emphasis across both sources and variants without URLs', () => {
    for (const result of projections(bubble('包裹已送達門市'))) {
      expect(result?.version).toBe(4);
      expect(MessageContentSchema.parse(result?.content)).toMatchObject({
        type: 'rich', altText: '配送通知', cards: [[{ text: '寄送進度', bold: true }, { text: '包裹已送達門市', bold: false }]],
      });
      expect(JSON.stringify(result)).not.toContain('example.org');
    }
  });
  it('reads header, hero, body and footer in order and joins span text', () => {
    const card = {
      type: 'bubble', footer: box({ type: 'text', text: '請於營業時間取貨' }),
      body: box({ type: 'text', contents: [{ type: 'span', text: '包裹' }, { type: 'span', text: '已到店' }] }),
      hero: box({ type: 'text', text: '寄送狀態' }), header: box({ type: 'text', text: '標題' }),
    };
    for (const result of projections(card)) {
      expect(result?.content).toMatchObject({ cards: [[{ text: '標題' }, { text: '寄送狀態' }, { text: '包裹已到店' }, { text: '請於營業時間取貨' }]] });
    }
  });
  it('keeps every kind of text without content filtering', () => {
    for (const text of ['登入驗證碼 123456', 'LINE Pay 已付款 NT$1,280', 'LW-ABCDEFGH', 'https://example.org', '銀行帳號 0123456789', 'ABCDEFG', '一二三四']) {
      for (const result of projections(bubble(text), 'Unknown heading')) {
        expect(result?.content).toMatchObject({ cards: [[{}, { text }]] });
      }
    }
  });
  it('preserves bubble order in a JSON carousel', () => {
    for (const result of projections(JSON.stringify({ type: 'carousel', contents: [bubble('已出貨'), bubble('運送中')] }))) {
      expect(result?.content).toMatchObject({ cards: [[{}, { text: '已出貨' }], [{}, { text: '運送中' }]] });
    }
  });
  it('skips unknown node types and keeps the readable text', () => {
    const card = { type: 'bubble', body: box({ type: 'mystery', text: 'x' }, { type: 'text', text: '保留' }, 7, null,
      { type: 'image', url: 'https://example.org/a.png' }) };
    expect(projectFlexCards(card)).toEqual({ cards: [[{ text: '保留', bold: false }]] });
    expect(projectFlexCards({ type: 'carousel', contents: [{ type: 'other' }, bubble('可讀')] }))
      .toMatchObject({ cards: [[{}, { text: '可讀' }]] });
  });
  it('truncates at the limits and keeps what was read', () => {
    const many = box(...Array.from({ length: 50 }, (_, i) => ({ type: 'text', text: `行${i}` })));
    const lines = (projectFlexCards({ type: 'bubble', body: many }) as { cards: unknown[][] }).cards[0]!;
    expect(lines).toHaveLength(40);
    expect(lines[39]).toEqual({ text: '行39', bold: false });
    const long = projectFlexCards({ type: 'bubble', body: box({ type: 'text', text: '長'.repeat(1500) }) }) as { cards: { text: string }[][] };
    expect(long.cards[0]![0]!.text).toHaveLength(1000);
    const bubbles = projectFlexCards({ type: 'carousel', contents: Array.from({ length: 8 }, () => bubble('卡')) }) as { cards: unknown[] };
    expect(bubbles.cards).toHaveLength(6);
    let deep: unknown = { type: 'text', text: '太深' };
    for (let i = 0; i < 12; i++) deep = box(deep);
    expect(projectFlexCards({ type: 'bubble', header: box({ type: 'text', text: '淺' }), body: deep }))
      .toEqual({ cards: [[{ text: '淺', bold: false }]] });
  });
  it('bounds serialized data by UTF-8 bytes before parsing', () => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      const projected = projectFlexCards('訂'.repeat(100_000));
      expect(parse).not.toHaveBeenCalled();
      expect(projected).toEqual({});
    } finally { parse.mockRestore(); }
  });
  it('retains the summary alone for invalid JSON or data without text', () => {
    for (const invalid of [null, '{bad', { type: 'unknown' }, { type: 'bubble', body: box({ type: 'text', text: '  ' }) }]) {
      for (const result of projections(invalid)) expect(result?.content).not.toHaveProperty('cards');
    }
  });
});
