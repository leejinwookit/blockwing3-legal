// 작업 대기열과 상태 관리. 화면과 터미널은 여기서 나오는 이벤트를 그대로 보여준다.
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { billingCycle } from './config.mjs';

const MIN_RUN_USD = 0.05;
export const ACTIVE = new Set(['running', 'waiting']);

export class Jobs extends EventEmitter {
  constructor({ config, store, engine }) {
    super();
    Object.assign(this, { config, store, engine });
    this.jobs = new Map();
    this.live = new Map(); // jobId -> { handle, asks, maxUsd }
    for (const job of store.loadJobs()) {
      this.jobs.set(job.id, job);
      if (ACTIVE.has(job.status) || job.status === 'queued') {
        // 프로그램이 꺼지면서 끊긴 작업. 비용이 드는 일이라 저절로 다시 시작하지 않는다.
        if (job.liveUsd) store.spend({ t: Date.now(), job: job.id, usd: job.liveUsd, estimated: true });
        job.usd += job.liveUsd || 0;
        Object.assign(job, { liveUsd: 0, status: 'stopped', endedAt: Date.now(), next: null });
        this.event(job, { kind: 'notice', level: 'warn', text: 'PC 프로그램이 꺼져 작업이 멈췄습니다. 이어서 지시하면 계속합니다.' });
      }
    }
  }

  list() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt).map((j) => this.view(j));
  }
  view(job) {
    const { next, allowed, sessionUsd, ...rest } = job;
    return { ...rest, asks: [...(this.live.get(job.id)?.asks.values() || [])].map((a) => a.ask) };
  }
  get(id) {
    const job = this.jobs.get(id);
    if (!job) throw Object.assign(new Error('없는 작업입니다.'), { status: 404 });
    return job;
  }

  usage() {
    const { creditUsd, monthlyCapUsd, billingDay } = this.config.data;
    const { start, end } = billingCycle(billingDay);
    let running = 0;
    for (const j of this.jobs.values()) running += j.liveUsd || 0;
    return { spentUsd: this.store.spentSince(start.getTime()) + running, creditUsd, monthlyCapUsd, start: start.getTime(), end: end.getTime() };
  }
  /** 실행 중인 작업들이 최대로 쓸 수 있는 돈까지 미리 떼어 놓은 뒤 남는 금액. */
  available() {
    const u = this.usage();
    let reserved = 0;
    for (const [id, l] of this.live) reserved += Math.max(0, l.maxUsd - (this.jobs.get(id).liveUsd || 0));
    return u.monthlyCapUsd - u.spentUsd - reserved;
  }

  create({ title, prompt, cwd, model, effort, mode, maxUsd }) {
    const job = {
      id: `${Date.now().toString(36)}${randomBytes(3).toString('hex')}`,
      title: title || prompt.replace(/^#+ .*$/gm, '').trim().split('\n')[0].slice(0, 60) || '새 작업',
      cwd, model, effort, mode, maxUsd,
      status: 'queued', createdAt: Date.now(), usd: 0, liveUsd: 0, sessionUsd: 0,
      seq: 0, todos: [], files: [], step: '', next: prompt,
    };
    this.jobs.set(job.id, job);
    this.event(job, { kind: 'user', text: prompt });
    this.pump();
    return job;
  }

  message(id, text) {
    const job = this.get(id);
    const live = this.live.get(id);
    if (live && !live.stopping && live.handle.push(text)) {
      this.event(job, { kind: 'user', text, midway: true });
      return;
    }
    this.event(job, { kind: 'user', text });
    job.next = job.next ? `${job.next}\n\n${text}` : text;
    if (!live) this.touch(job, { status: 'queued', error: null });
    this.pump();
  }

  stop(id) {
    const job = this.get(id);
    const live = this.live.get(id);
    job.next = null;
    if (live) {
      live.stopping = true;
      for (const a of [...live.asks.values()]) a.settle({ decision: 'deny', message: '사용자가 작업을 멈췄습니다.' });
      live.handle.stop();
      this.touch(job, { step: '멈추는 중' });
    } else if (job.status === 'queued') this.touch(job, { status: 'stopped', endedAt: Date.now() });
  }

  answer(id, askId, answer) {
    this.get(id);
    const a = this.live.get(id)?.asks.get(askId);
    if (!a) throw Object.assign(new Error('이미 처리된 요청입니다.'), { status: 409 });
    a.settle(answer);
  }

  remove(id) {
    const job = this.get(id);
    if (this.live.has(id)) throw Object.assign(new Error('실행 중인 작업은 먼저 멈춰야 지울 수 있습니다.'), { status: 409 });
    this.jobs.delete(id);
    this.store.remove(id);
    this.emit('removed', job.id);
  }

  stopAll() {
    for (const id of this.live.keys()) this.stop(id);
    return Promise.allSettled([...this.live.values()].map((l) => l.finished));
  }

  /** 같은 폴더의 작업은 서로 파일을 덮어쓰지 않게 한 번에 하나만 실행한다. */
  pump() {
    const busy = new Set([...this.live.keys()].map((id) => this.jobs.get(id).cwd));
    for (const job of [...this.jobs.values()].filter((j) => j.status === 'queued' && j.next)) {
      if (this.live.size >= this.config.data.parallel) break;
      if (busy.has(job.cwd)) continue;
      const maxUsd = Math.min(job.maxUsd, this.available());
      if (maxUsd < MIN_RUN_USD) {
        if (this.live.size) break; // 실행 중인 작업이 끝나면 예산이 풀릴 수 있다
        const text = '이번 달 사용 한도에 닿아 시작하지 않았습니다. 설정에서 월 한도를 올리거나 다음 결제일까지 기다리세요.';
        this.event(job, { kind: 'notice', level: 'error', text });
        this.touch(job, { status: 'error', error: text, endedAt: Date.now(), next: null });
        continue;
      }
      busy.add(job.cwd);
      this.#run(job, maxUsd);
    }
  }

  #run(job, maxUsd) {
    const prompt = job.next;
    job.next = null;
    const live = { asks: new Map(), maxUsd, stopping: false };
    this.live.set(job.id, live);
    this.touch(job, { status: 'running', startedAt: Date.now(), endedAt: null, liveUsd: 0, step: '준비 중', error: null });

    const cb = {
      event: (e) => {
        if (e.kind === 'todos') job.todos = e.items;
        if (e.kind === 'tool') {
          job.step = [e.label, e.detail].filter(Boolean).join(' · ').slice(0, 160);
          if (e.file && !job.files.includes(e.file)) job.files.push(e.file);
        }
        if (e.kind === 'text') job.step = '답변 작성 중';
        this.event(job, e);
        this.touch(job);
      },
      delta: (text) => this.emit('delta', { id: job.id, text }),
      cost: (usd) => this.touch(job, { liveUsd: usd }),
      session: (sessionId) => this.touch(job, { sessionId }),
      ask: (ask, signal) =>
        new Promise((resolve) => {
          const settle = (answer) => {
            if (!live.asks.delete(ask.id)) return;
            this.event(job, { kind: 'ask_done', id: ask.id, label: ask.label, detail: ask.detail, askKind: ask.kind, decision: answer.decision, answers: answer.answers, message: answer.message });
            this.touch(job, { status: live.asks.size ? 'waiting' : 'running' });
            resolve(answer);
          };
          live.asks.set(ask.id, { ask, settle });
          signal?.addEventListener('abort', () => settle({ decision: 'deny', message: '작업이 멈췄습니다.' }), { once: true });
          this.touch(job, { status: 'waiting' });
          this.emit('ask', { job: this.view(job), ask });
        }),
    };

    live.finished = (async () => {
      let r;
      try {
        live.handle = this.engine.start(job, { prompt, maxUsd }, cb);
        r = await live.handle.done;
      } catch (e) {
        r = { status: 'error', usd: job.liveUsd || 0, turns: 0, error: e.message };
      }
      for (const a of [...live.asks.values()]) a.settle({ decision: 'deny', message: '작업이 끝났습니다.' });
      this.live.delete(job.id);
      if (r.usd) this.store.spend({ t: Date.now(), job: job.id, usd: r.usd });
      const ms = Date.now() - job.startedAt;
      this.event(job, { kind: 'done', status: r.status, usd: r.usd, turns: r.turns, ms, maxUsd, error: r.error });
      this.touch(job, {
        status: job.next ? 'queued' : r.status, usd: job.usd + r.usd, liveUsd: 0, sessionUsd: r.sessionUsd ?? job.sessionUsd,
        endedAt: Date.now(), step: '', error: r.error || null,
      });
      this.emit('usage');
      this.pump();
    })();
  }

  event(job, e) {
    const full = JSON.parse(this.#redact(JSON.stringify({ seq: ++job.seq, t: Date.now(), ...e })));
    this.store.append(job.id, full);
    this.emit('event', { id: job.id, event: full, job });
  }
  touch(job, patch = {}) {
    Object.assign(job, patch);
    this.store.saveJob(job);
    this.emit('job', this.view(job));
  }
  /** 작업 중 실행한 명령이 환경 변수를 출력하더라도 API 키가 기록과 휴대폰 화면에 남지 않게 한다. */
  #redact(s) {
    const key = this.config.data.apiKey;
    return key ? s.replaceAll(key, '[API 키 가림]') : s;
  }
}
