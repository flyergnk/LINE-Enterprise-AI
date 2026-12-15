// The uplink of an Agent account call: 20 ms clock, 120 s queue, one writer. Test doubles only; fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OPUS_FRAME_BYTES } from './opus-codec.js';
import { Uplink, UPLINK_FRAME_MS, UPLINK_MAX_QUEUE_MS } from './uplink.js';

const frames = (count: number): Buffer => Buffer.alloc(count * OPUS_FRAME_BYTES);

function makeUplink() {
  const sent: Uint8Array[] = [];
  let counter = 0;
  const uplink = new Uplink({ encode: () => Uint8Array.of(++counter), send: (packet) => { sent.push(packet); } });
  return { uplink, sent };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Uplink clock', () => {
  it('sends the first packet at once and then one packet for each 20 ms', async () => {
    const { uplink, sent } = makeUplink();
    const session = uplink.open(48_000, {});
    session.write(frames(3));
    expect(sent).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(sent.map((packet) => packet[0])).toEqual([1]);
    await vi.advanceTimersByTimeAsync(UPLINK_FRAME_MS - 1);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.map((packet) => packet[0])).toEqual([1, 2]);
    await vi.advanceTimersByTimeAsync(UPLINK_FRAME_MS);
    expect(sent.map((packet) => packet[0])).toEqual([1, 2, 3]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(3);
    uplink.close();
  });

  it('pads a last chunk that is less than one frame (queue empty) with silence, plays it and reports idle', async () => {
    const { uplink, sent } = makeUplink();
    const onIdle = vi.fn();
    const session = uplink.open(48_000, { onIdle });
    session.write(Buffer.alloc(OPUS_FRAME_BYTES / 2));
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toHaveLength(1);
    expect(onIdle).toHaveBeenCalledTimes(1);
    uplink.close();
  });

  it('reports the played time and the idle state', async () => {
    const { uplink } = makeUplink();
    const played: number[] = [];
    const onIdle = vi.fn();
    const session = uplink.open(48_000, { onPlayed: (ms) => played.push(ms), onIdle });
    session.write(frames(2));
    await vi.advanceTimersByTimeAsync(UPLINK_FRAME_MS);
    expect(played).toEqual([20, 40]);
    expect(onIdle).toHaveBeenCalledTimes(1);
    uplink.close();
  });

  it('does not send a packet that the codec did not give', async () => {
    const send = vi.fn();
    const uplink = new Uplink({ encode: () => null, send });
    uplink.open(48_000, {}).write(frames(2));
    await vi.advanceTimersByTimeAsync(100);
    expect(send).not.toHaveBeenCalled();
    uplink.close();
  });

  it('stops the clock and drops the queue when the uplink closes', async () => {
    const { uplink, sent } = makeUplink();
    uplink.open(48_000, {}).write(frames(5));
    await vi.advanceTimersByTimeAsync(0);
    uplink.close();
    expect(uplink.queuedMs()).toBe(0);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent).toHaveLength(1);
  });
});

describe('Uplink queue limit', () => {
  const maxFrames = UPLINK_MAX_QUEUE_MS / UPLINK_FRAME_MS;

  it('accepts 120 s and refuses the next write as a whole with media_queue_full', () => {
    const { uplink } = makeUplink();
    const onError = vi.fn();
    const session = uplink.open(48_000, { onError });
    session.write(frames(maxFrames));
    expect(uplink.queuedMs()).toBe(UPLINK_MAX_QUEUE_MS);
    expect(onError).not.toHaveBeenCalled();
    session.write(frames(1));
    expect(onError).toHaveBeenCalledWith('media_queue_full');
    expect(uplink.queuedMs()).toBe(UPLINK_MAX_QUEUE_MS);
    uplink.close();
  });

  it('refuses a write that does not fit and keeps none of its frames', () => {
    const { uplink } = makeUplink();
    const onError = vi.fn();
    const session = uplink.open(48_000, { onError });
    session.write(frames(maxFrames - 1));
    session.write(frames(2));
    expect(onError).toHaveBeenCalledWith('media_queue_full');
    expect(uplink.queuedMs()).toBe(UPLINK_MAX_QUEUE_MS - UPLINK_FRAME_MS);
    session.write(frames(1));
    expect(uplink.queuedMs()).toBe(UPLINK_MAX_QUEUE_MS);
    uplink.close();
  });
});

describe('Uplink writers', () => {
  it('opens one writer at a time and refuses the second with media_uplink_busy', async () => {
    const { uplink, sent } = makeUplink();
    const first = uplink.open(48_000, {});
    expect(uplink.busy).toBe(true);
    const onError = vi.fn();
    const second = uplink.open(48_000, { onError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith('media_uplink_busy');
    second.write(frames(1));
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toHaveLength(0);
    first.write(frames(1));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toHaveLength(1);
    uplink.close();
  });

  it('lets a new writer open after the open writer closes, and ignores a repeated close of the old session', async () => {
    const { uplink } = makeUplink();
    const first = uplink.open(48_000, {});
    first.close();
    expect(uplink.busy).toBe(false);
    const onError = vi.fn();
    const second = uplink.open(48_000, { onError });
    expect(uplink.busy).toBe(true);
    first.close();
    expect(uplink.busy).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).not.toHaveBeenCalled();
    second.close();
    expect(uplink.busy).toBe(false);
    uplink.close();
  });

  it('refuses a writer after the uplink closed with call_not_active', async () => {
    const { uplink } = makeUplink();
    uplink.close();
    const onError = vi.fn();
    uplink.open(48_000, { onError });
    await vi.advanceTimersByTimeAsync(0);
    expect(onError).toHaveBeenCalledWith('call_not_active');
  });

  it('reports ready with the 48 kHz output format', async () => {
    const { uplink } = makeUplink();
    const onReady = vi.fn();
    uplink.open(24_000, { onReady });
    await vi.advanceTimersByTimeAsync(0);
    expect(onReady).toHaveBeenCalledWith({ rate: 48_000, channels: 1, bits: 16, float: false, inputRate: 24_000 });
    uplink.close();
  });
});
