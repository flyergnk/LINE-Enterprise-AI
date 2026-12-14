import { z } from 'zod';

// Structure limits only. The user's own messages are shown in full; content filtering belongs to Agent outputs.
export const FLEX_MAX_BUBBLES = 6;
export const FLEX_MAX_LINES = 40;
export const FLEX_MAX_LINE_CHARS = 1000;

export const FlexCardSchema = z.array(
  z.array(z.strictObject({ text: z.string().min(1).max(FLEX_MAX_LINE_CHARS), bold: z.boolean() })).min(1).max(FLEX_MAX_LINES),
).min(1).max(FLEX_MAX_BUBBLES);
