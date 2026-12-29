// 작업 기록 저장소. 작업 정보는 JSON, 진행 기록은 한 줄에 하나씩 쌓는 JSONL.
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from './config.mjs';

export class Store {
  constructor(dir) {
    this.dir = path.join(dir, 'jobs');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    this.ledgerFile = path.join(dir, 'spend.jsonl');
  }
  meta(id) {
    return path.join(this.dir, `${id}.json`);
  }
  log(id) {
    return path.join(this.dir, `${id}.jsonl`);
  }
  loadJobs() {
    const jobs = [];
    for (const f of fs.readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        jobs.push(JSON.parse(fs.readFileSync(path.join(this.dir, f), 'utf8')));
      } catch {
        // 저장 도중 꺼져 깨진 파일은 건너뛴다.
      }
    }
    return jobs.sort((a, b) => a.createdAt - b.createdAt);
  }
  saveJob(job) {
    writeJson(this.meta(job.id), job);
  }
  append(id, event) {
    fs.appendFileSync(this.log(id), JSON.stringify(event) + '\n', { mode: 0o600 });
  }
  events(id, after = 0) {
    return readLines(this.log(id)).filter((e) => e.seq > after);
  }
  remove(id) {
    fs.rmSync(this.meta(id), { force: true });
    fs.rmSync(this.log(id), { force: true });
  }
  // 지출 장부는 작업을 지워도 남는다. 그래야 이번 달 사용액이 줄어들지 않는다.
  spend(entry) {
    fs.appendFileSync(this.ledgerFile, JSON.stringify(entry) + '\n', { mode: 0o600 });
  }
  spentSince(ms) {
    return readLines(this.ledgerFile).reduce((sum, e) => (e.t >= ms ? sum + e.usd : sum), 0);
  }
}

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // 마지막 줄이 잘린 경우
    }
  }
  return out;
}
