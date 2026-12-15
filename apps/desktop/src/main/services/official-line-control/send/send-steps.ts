// Send steps of one item: text (fill -> Enter -> result check) and media (image: paste -> Enter -> result check; file: dialog -> result check).
// Port of sendText and sendMedia of LineBridge src/main/mcp/tools/uia/send-to-target.ts. The steps assume that the chat is open and that the state check
// passed. They write no log and make no permission decision. The UIA parts come in as ports (the assembly point creates them).
// State rules (same as LineBridge): a failure before Enter is `failed` (nothing sent); an Enter or a dialog that may have sent (mayHaveSent) and a
// failed result check are `unknown`; a result check that says failed or unknown keeps that state with the codes below.
// The real lower code of a failed step is kept as `code` (and `cause` when the step has one); it is never replaced by a general code.
import type { ImagePaster, FileDialogSender, ResultChecker, SendAction, TextMention } from '../../official-line-uia/index.js';

/** Codes that these steps make themselves: the verdict of the result check. */
export const SEND_STEP_CODES = ['official_line_send_result_failed', 'official_line_send_result_unknown'] as const;
export type SendStepCode = typeof SEND_STEP_CODES[number];

/** The mention plan of one text item (the mention component makes it). */
export interface SendTextPlan {
  mentions: readonly TextMention[];
  /** The text that is typed (a space is added before a mention that follows a non-space character). */
  text: string;
  /** The input box value after the mentions (each mention is U+FFFC). */
  inputText: string;
  /** The text of the message in the list after the send. */
  messageText: string;
}

export interface SendTextPorts {
  sendAction: Pick<SendAction, 'fillText' | 'pressEnter'>;
  resultChecker: Pick<ResultChecker, 'check'>;
}
export interface SendMediaPorts {
  sendAction: Pick<SendAction, 'pressImageEnter'>;
  imagePaster: ImagePaster;
  fileSender: FileDialogSender;
  resultChecker: Pick<ResultChecker, 'checkMedia'>;
}

/** The state of one item after the steps. `sameName` is internal: the chat was opened with a content check (another chat has the same name). */
export interface SendStepResult { state: 'sent' | 'failed' | 'unknown'; code?: string; cause?: string; sameName?: boolean }

function failureOf(state: 'failed' | 'unknown', result: { code: string; cause?: string }): SendStepResult {
  return { state, code: result.code, ...(typeof result.cause === 'string' ? { cause: result.cause } : {}) };
}

function verdictOf(result: 'sent' | 'failed' | 'unknown'): SendStepResult {
  if (result === 'sent') return { state: 'sent' };
  return { state: result, code: result === 'failed' ? 'official_line_send_result_failed' : 'official_line_send_result_unknown' };
}

/** Text: fill the input box, press Enter, check the result. With a mention plan that has mentions, the plan texts are used. */
export async function sendText(ports: SendTextPorts, title: string, text: string, signal: AbortSignal, plan?: SendTextPlan,
  chatType?: string): Promise<SendStepResult> {
  const mentioned = plan !== undefined && plan.mentions.length > 0;
  const filled = mentioned ? await ports.sendAction.fillText(title, plan.text, signal, plan.mentions, chatType)
    : await ports.sendAction.fillText(title, text, signal, undefined, chatType);
  if (!filled.ok) return failureOf('failed', filled);
  const entered = await ports.sendAction.pressEnter(title, mentioned ? plan.inputText : text, signal, filled.gate ?? undefined, chatType);
  if (!entered.ok) return failureOf(entered.mayHaveSent ? 'unknown' : 'failed', entered);
  const checked = mentioned ? await ports.resultChecker.check(title, plan.messageText, entered.before, signal, plan.inputText, chatType)
    : await ports.resultChecker.check(title, text, entered.before, signal, undefined, chatType);
  if (!checked.ok) return failureOf('unknown', checked);
  return verdictOf(checked.result);
}

/**
 * Media. Image: paste (clipboard) -> Enter -> result check; a failed paste is `failed` (a paste sends nothing).
 * File: file dialog ("Open" sends at once) -> result check; a failure before the button is `failed`, a failure that may have sent is `unknown`.
 */
export async function sendMedia(ports: SendMediaPorts, title: string, media: 'image' | 'file', path: string, signal: AbortSignal,
  chatType?: string): Promise<SendStepResult> {
  let before: { count: number; last: string | null; tail: string[] };
  if (media === 'image') {
    const pasted = await ports.imagePaster.pasteImage(title, path, signal, chatType);
    if (!pasted.ok) return failureOf('failed', pasted);
    const entered = await ports.sendAction.pressImageEnter(title, signal, pasted.gate ?? undefined, chatType);
    if (!entered.ok) return failureOf(entered.mayHaveSent ? 'unknown' : 'failed', entered);
    before = entered.before;
  } else {
    const opened = await ports.fileSender.sendFile(title, path, signal, chatType);
    if (!opened.ok) return failureOf(opened.mayHaveSent ? 'unknown' : 'failed', opened);
    before = opened.before;
  }
  const checked = await ports.resultChecker.checkMedia(title, media, before, signal, chatType);
  if (!checked.ok) return failureOf('unknown', checked);
  return verdictOf(checked.result);
}
