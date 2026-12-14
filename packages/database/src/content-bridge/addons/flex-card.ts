import { cutKeepingSecretsWhole, FLEX_MAX_BUBBLES, FLEX_MAX_LINES, FLEX_MAX_LINE_CHARS } from '@line-agent/contracts';

const FLEX_MAX_BYTES = 262_144;
const FLEX_MAX_DEPTH = 8;
const FLEX_NODE_BUDGET = 1024;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function clip(text: string): string {
  const trimmed = text.replaceAll('\0', '�').trim();
  if (trimmed.length <= FLEX_MAX_LINE_CHARS) return trimmed;
  let cut = cutKeepingSecretsWhole(trimmed, FLEX_MAX_LINE_CHARS);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return cut;
}

// Read every text and span text of a Flex bubble or carousel in document order.
// Unknown node types are skipped. A reached limit stops the reading and keeps what was read.
export function projectFlexCards(value: unknown) {
  let root = value;
  if (typeof value === 'string') {
    if (value.length > FLEX_MAX_BYTES || Buffer.byteLength(value, 'utf8') > FLEX_MAX_BYTES) return {};
    try { root = JSON.parse(value); } catch { return {}; }
  }
  if (!record(root)) return {};
  const bubbles = root.type === 'carousel' ? root.contents : [root];
  if (!Array.isArray(bubbles)) return {};
  const cards: { text: string; bold: boolean }[][] = [];
  let budget = FLEX_NODE_BUDGET;
  for (const bubble of bubbles) {
    if (cards.length >= FLEX_MAX_BUBBLES || budget <= 0) break;
    if (!record(bubble) || bubble.type !== 'bubble') continue;
    const lines: { text: string; bold: boolean }[] = [];
    // Returns false when reading must stop for this bubble.
    function visit(node: unknown, depth: number): boolean {
      if (--budget < 0 || lines.length >= FLEX_MAX_LINES) return false;
      if (!record(node) || depth > FLEX_MAX_DEPTH) return true;
      if (node.type === 'box') {
        if (!Array.isArray(node.contents)) return true;
        for (const child of node.contents) if (!visit(child, depth + 1)) return false;
      } else if (node.type === 'text') {
        let text: unknown = node.text;
        if (Array.isArray(node.contents) && node.contents.length) {
          let joined = '';
          for (const span of node.contents) {
            if (--budget < 0) return false;
            if (record(span) && span.type === 'span' && typeof span.text === 'string') joined += span.text;
          }
          text = joined;
        }
        if (typeof text === 'string') {
          const line = clip(text);
          if (line) lines.push({ text: line, bold: node.weight === 'bold' });
        }
      }
      return true;
    }
    for (const section of [bubble.header, bubble.hero, bubble.body, bubble.footer]) {
      if (section !== undefined && !visit(section, 0)) break;
    }
    if (lines.length) cards.push(lines);
  }
  return cards.length ? { cards } : {};
}
