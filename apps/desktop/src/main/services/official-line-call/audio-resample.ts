// 純函式：PCM16LE 單聲道的取樣率轉換（線性內插）與切成 20 ms 的段落（LineBridge 新寫）。
// 錄音裝置的取樣率（通常 48000）轉成 agent 在 hello 選的 16000 或 24000。

/** PCM16LE bytes → 新的取樣率。長度是奇數時丟掉最後一個 byte。 */
export function resamplePcm16(input: Uint8Array, fromRate: number, toRate: number): Uint8Array {
  const samples = Math.floor(input.byteLength / 2);
  if (samples === 0 || fromRate <= 0 || toRate <= 0) return new Uint8Array(0);
  const view = new DataView(input.buffer, input.byteOffset, samples * 2);
  if (fromRate === toRate) return new Uint8Array(input.buffer.slice(input.byteOffset, input.byteOffset + samples * 2));
  const outSamples = Math.floor((samples * toRate) / fromRate);
  const out = new Uint8Array(outSamples * 2);
  const outView = new DataView(out.buffer);
  for (let i = 0; i < outSamples; i++) {
    const position = (i * fromRate) / toRate;
    const left = Math.floor(position);
    const right = Math.min(left + 1, samples - 1);
    const fraction = position - left;
    const value = view.getInt16(left * 2, true) * (1 - fraction) + view.getInt16(right * 2, true) * fraction;
    outView.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(value))), true);
  }
  return out;
}

/** 前次剩下的 bytes 加上新的 bytes，切成固定長度的段落；回傳段落與剩下的部分。 */
export function splitFrames(pending: Uint8Array, incoming: Uint8Array, frameBytes: number): { frames: Uint8Array[]; rest: Uint8Array } {
  const all = new Uint8Array(pending.byteLength + incoming.byteLength);
  all.set(pending, 0);
  all.set(incoming, pending.byteLength);
  const frames: Uint8Array[] = [];
  let offset = 0;
  while (offset + frameBytes <= all.byteLength) {
    frames.push(all.slice(offset, offset + frameBytes));
    offset += frameBytes;
  }
  return { frames, rest: all.slice(offset) };
}
