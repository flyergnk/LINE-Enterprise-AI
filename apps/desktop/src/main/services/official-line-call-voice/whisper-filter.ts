// Filter for the result of one recognition. A result that the engine made out of noise never goes to the Agent.
// The reason code of a dropped result goes to the record; the text never does.
import type { WhisperResult } from './whisper-server.js';

/** Engine thresholds (the defaults of whisper.cpp: no-speech 0.6, log probability -1.0). */
export const WHISPER_NO_SPEECH_THRESHOLD = 0.6;
export const WHISPER_LOGPROB_THRESHOLD = -1.0;

/**
 * Lines that whisper writes when it gets noise or silence (training-data subtitle credits and sign-offs), for zh, en, ja and ko.
 * Each entry is in the form of `normalizeForMatch`. The match is exact: a longer text that contains a line is kept.
 * Short words that a caller says for real (for example 謝謝, 再見, thank you) are not in the list.
 */
export const WHISPER_HALLUCINATION_LINES: ReadonlySet<string> = new Set([
  // zh
  '謝謝觀看', '謝謝大家觀看', '感謝觀看', '感謝您的觀看', '謝謝收看', '感謝收看', '謝謝大家收看', '下集再見', '我們下期再見', '請訂閱', '請訂閱我的頻道',
  '請不吝點贊訂閱轉發打賞支持明鏡與點點欄目', '字幕由amaraorg社區提供', '中文字幕由amaraorg社群提供', '字幕jchong', '字幕志願者楊茜茜', '由amaraorg社群提供的字幕',
  '谢谢观看', '谢谢大家观看', '感谢观看', '请订阅', '字幕由amaraorg社区提供',
  // en
  'thankyouforwatching', 'thanksforwatching', 'pleasesubscribe', 'subtitlesbytheamaraorgcommunity', 'seeyouinthenextvideo', 'thankyouforlistening',
  // ja
  'ご視聴ありがとうございました', 'ご視聴ありがとうございます', 'チャンネル登録お願いします', '最後までご視聴いただきありがとうございました', 'チャンネル登録をお願いします',
  // ko
  '시청해주셔서감사합니다', '구독과좋아요부탁드립니다', '구독과좋아요알림설정부탁드립니다',
]);

/** NFKC, lower case, and only letters and digits stay (punctuation and spaces go). */
export function normalizeForMatch(text: string): string {
  return text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

export type WhisperJudgement = { keep: true; text: string } | { keep: false; reason: 'empty' | 'no_speech' | 'low_logprob' | 'hallucination' };

/**
 * Keeps or drops one result.
 * - empty: no text after trim.
 * - no_speech: the engine reports no speech (no_speech_prob >= 0.6) and a log probability below -1.0.
 * - low_logprob: the mean log probability is below -1.0 (the engine's own limit for a failed decode; with the temperature fallback off this is the noise case).
 * - hallucination: the normalized text equals a line of `WHISPER_HALLUCINATION_LINES`.
 */
export function judgeWhisperResult(result: WhisperResult): WhisperJudgement {
  const text = result.text.trim();
  if (text === '') return { keep: false, reason: 'empty' };
  const logprob = result.avgLogprob;
  if (logprob !== null && logprob < WHISPER_LOGPROB_THRESHOLD) {
    return { keep: false, reason: result.noSpeechProb !== null && result.noSpeechProb >= WHISPER_NO_SPEECH_THRESHOLD ? 'no_speech' : 'low_logprob' };
  }
  if (WHISPER_HALLUCINATION_LINES.has(normalizeForMatch(text))) return { keep: false, reason: 'hallucination' };
  return { keep: true, text };
}
