// Output test of the call voice settings: speak one fixed text with a synthesis voice to one playback device.
// It starts one speech process and one playback process (LineMedia.exe), passes the PCM from the first to the second,
// and closes both when the sound ended, when an error came, or after the time limit. It stores no audio and logs nothing.
// The result comes only after both processes exited (or after a short wait for the exit), so no process outlives the test.
import type { MediaClient } from '../../official-line-call/index.js';

/** Sample rate of the test (the same rate as the voice service). */
export const VOICE_TEST_SAMPLE_RATE = 48_000;
/** Time limit of one test. */
export const VOICE_TEST_MAX_MS = 10_000;
/** Time that the test waits for the exit of both processes after it closed them. */
export const VOICE_TEST_EXIT_WAIT_MS = 3_000;

export type VoicePlayResult = { ok: true } | { ok: false; code: string };

/**
 * Speaks `text` with `voice` to `deviceId`. Resolves one time, after both processes exited (or `exitWaitMs` after the close).
 * Failure codes: the real code of the media program, `voice_test_timeout`, `voice_test_no_audio` or `media_failed`.
 */
export function playVoiceTest(media: Pick<MediaClient, 'startSpeech' | 'startPlayback'>, voice: string, deviceId: string, text: string,
  maxMs: number = VOICE_TEST_MAX_MS, exitWaitMs: number = VOICE_TEST_EXIT_WAIT_MS): Promise<VoicePlayResult> {
  return new Promise((resolve) => {
    let settled = false;
    let gotAudio = false;
    let utteranceEnded = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let speech: ReturnType<MediaClient['startSpeech']> | null = null;
    let playback: ReturnType<MediaClient['startPlayback']> | null = null;
    // Each flag is set when the process exited, or when it was never started.
    let speechExited = false;
    let playbackExited = false;
    let result: VoicePlayResult = { ok: false, code: 'media_failed' };
    let exitTimer: ReturnType<typeof setTimeout> | null = null;
    let done = false;
    const resolveOnce = (): void => {
      if (done) return;
      done = true;
      if (exitTimer) clearTimeout(exitTimer);
      resolve(result);
    };
    const checkExited = (): void => { if (settled && speechExited && playbackExited) resolveOnce(); };
    const finish = (next: VoicePlayResult): void => {
      if (settled) return;
      settled = true;
      result = next;
      if (timer) clearTimeout(timer);
      try { speech?.close(); } catch { speechExited = true; }
      try { playback?.close(); } catch { playbackExited = true; }
      exitTimer = setTimeout(resolveOnce, exitWaitMs);
      checkExited();
    };
    timer = setTimeout(() => { finish({ ok: false, code: 'voice_test_timeout' }); }, maxMs);
    try {
      playback = media.startPlayback(deviceId, VOICE_TEST_SAMPLE_RATE, {
        onError: (code) => { finish({ ok: false, code }); },
        // The playback process exits after it played the queued audio (end() was called): that is the normal end.
        onExit: (code) => {
          playbackExited = true;
          finish(code === 0 && gotAudio ? { ok: true } : { ok: false, code: gotAudio ? 'media_failed' : 'voice_test_no_audio' });
          checkExited();
        },
      });
      speech = media.startSpeech(voice, VOICE_TEST_SAMPLE_RATE, {
        onAudio: (pcm) => { gotAudio = true; playback?.write(pcm); },
        onUtteranceEnd: () => {
          utteranceEnded = true;
          if (!gotAudio) finish({ ok: false, code: 'voice_test_no_audio' });
          else playback?.end();
        },
        onError: (code) => { finish({ ok: false, code }); },
        onExit: () => {
          speechExited = true;
          if (!utteranceEnded) finish({ ok: false, code: 'media_failed' });
          checkExited();
        },
      });
      speech.speak(text);
    } catch {
      // A process that did not start never exits: its flag is set here.
      if (playback === null) playbackExited = true;
      if (speech === null) speechExited = true;
      finish({ ok: false, code: 'media_failed' });
    }
  });
}
