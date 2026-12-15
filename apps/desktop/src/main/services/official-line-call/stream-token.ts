// F9：串流 token，一通電話一個，掛斷就失效（LineBridge 新寫）。只在記憶體，不寫 log。
import { randomBytes, timingSafeEqual } from 'node:crypto';

export class StreamTokens {
  private readonly byCall = new Map<string, string>();

  /** 這通電話的 token；已經發過就回同一個。 */
  issue(callId: string): string {
    const existing = this.byCall.get(callId);
    if (existing) return existing;
    const token = randomBytes(32).toString('base64url');
    this.byCall.set(callId, token);
    return token;
  }

  /** token 對應的 callId；不對回 null。逐一用固定時間比較。 */
  verify(token: string): string | null {
    const given = Buffer.from(token);
    for (const [callId, expected] of this.byCall) {
      const wanted = Buffer.from(expected);
      if (wanted.length === given.length && timingSafeEqual(wanted, given)) return callId;
    }
    return null;
  }

  revoke(callId: string): void {
    this.byCall.delete(callId);
  }

  revokeAll(): void {
    this.byCall.clear();
  }
}
