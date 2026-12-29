// 기기 등록. QR에는 10분짜리 일회용 코드만 들어가고, 등록된 기기마다 따로 긴 비밀값을 발급한다.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const CODE_MS = 10 * 60_000;
const sha = (s) => createHash('sha256').update(s).digest('hex');
const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export class Auth {
  constructor(config) {
    this.config = config;
    this.codes = new Map(); // sha(code) -> 만료 시각
    this.fails = [];
  }
  invite() {
    const now = Date.now();
    for (const [k, exp] of this.codes) if (exp < now) this.codes.delete(k);
    const code = randomBytes(18).toString('base64url');
    this.codes.set(sha(code), now + CODE_MS);
    return code;
  }
  pair(code, name) {
    const now = Date.now();
    this.fails = this.fails.filter((t) => now - t < 60_000);
    if (this.fails.length >= 20) throw Object.assign(new Error('등록 시도가 너무 많습니다. 1분 뒤 다시 하세요.'), { status: 429 });
    const key = sha(String(code || ''));
    const exp = this.codes.get(key);
    if (!exp || exp < now) {
      this.fails.push(now);
      throw Object.assign(new Error('등록 코드가 만료됐거나 이미 쓰였습니다. PC에서 새 QR을 띄우세요.'), { status: 403 });
    }
    this.codes.delete(key);
    const secret = randomBytes(32).toString('base64url');
    const device = { id: randomBytes(6).toString('hex'), name: String(name || '기기').slice(0, 40), hash: sha(secret), createdAt: now, seenAt: now };
    this.config.update({ devices: [...this.config.data.devices, device] });
    return { device, cookie: `${device.id}.${secret}` };
  }
  check(cookie) {
    const [id, secret] = String(cookie || '').split('.');
    if (!id || !secret) return null;
    const d = this.config.data.devices.find((x) => x.id === id);
    if (!d || !same(d.hash, sha(secret))) return null;
    if (Date.now() - d.seenAt > 60_000) {
      d.seenAt = Date.now();
      this.config.save();
    }
    return d;
  }
  revoke(id) {
    this.config.update({ devices: this.config.data.devices.filter((d) => d.id !== id) });
  }
}
