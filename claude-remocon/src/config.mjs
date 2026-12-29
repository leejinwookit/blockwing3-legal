// 설정 파일 읽기/쓰기. 모든 데이터는 사용자 홈의 .claude-remocon 폴더에만 저장한다.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const DEFAULTS = {
  apiKey: '',
  port: 7420,
  folders: [],
  creditUsd: 200, // 플랜에 포함된 월간 크레딧
  monthlyCapUsd: 190, // 이 금액에 닿으면 새 작업을 시작하지 않는다
  billingDay: 1,
  parallel: 2,
  devices: [],
  templates: [],
};

export function writeJson(file, value) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

export class Config {
  constructor(dir = process.env.REMOCON_HOME || path.join(os.homedir(), '.claude-remocon')) {
    this.dir = dir;
    this.file = path.join(dir, 'config.json');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let saved = {};
    if (fs.existsSync(this.file)) {
      try {
        saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      } catch (e) {
        throw new Error(`설정 파일을 읽을 수 없습니다: ${this.file}\n${e.message}`);
      }
    }
    this.data = { ...structuredClone(DEFAULTS), ...saved };
  }
  save() {
    writeJson(this.file, this.data);
  }
  update(patch) {
    Object.assign(this.data, patch);
    this.save();
  }
}

/** 결제일 기준으로 이번 크레딧 주기의 시작과 끝을 구한다. 31일처럼 없는 날짜는 그달 말일로 맞춘다. */
export function billingCycle(day, now = new Date()) {
  const at = (y, m) => {
    const last = new Date(y, m + 1, 0).getDate();
    return new Date(y, m, Math.min(day, last));
  };
  const y = now.getFullYear();
  const m = now.getMonth();
  return now >= at(y, m) ? { start: at(y, m), end: at(y, m + 1) } : { start: at(y, m - 1), end: at(y, m) };
}
