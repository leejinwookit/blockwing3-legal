import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { Config } from '../src/config.mjs';
import { ClaudeEngine } from '../src/engine.mjs';
import { Jobs } from '../src/jobs.mjs';
import { Store } from '../src/store.mjs';
import { isMain, mockApi, text, tool } from './mock-api.mjs';

const KEY = 'sk-ant-test-LINKED-ORG-KEY';
// 사용자의 PC에 다른 인증이 섞여 있는 상황을 흉내 낸다.
process.env.ANTHROPIC_API_KEY = 'sk-ant-WRONG';
process.env.ANTHROPIC_AUTH_TOKEN = 'WRONG-TOKEN';
process.env.CLAUDE_CODE_OAUTH_TOKEN = 'WRONG-OAUTH';
const cleanup = [];
after(() => cleanup.forEach((f) => f()));

async function setup(script, conf = {}) {
  let step = 0;
  const api = await mockApi(async (body, call) => (isMain(body) ? await script(step++, body, call) : { content: [text('제목')] }));
  process.env.REMOCON_API_BASE_URL = api.url;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remocon-test-'));
  const cwd = path.join(home, 'work');
  fs.mkdirSync(cwd);
  const config = new Config(path.join(home, 'data'));
  config.update({ apiKey: KEY, folders: [cwd], ...conf });
  const store = new Store(config.dir);
  const jobs = new Jobs({ config, store, engine: new ClaudeEngine({ config }) });
  cleanup.push(() => (api.close(), fs.rmSync(home, { recursive: true, force: true })));
  const make = (over = {}) => jobs.create({ prompt: '해줘', cwd, model: 'claude-opus-5-6', effort: 'medium', mode: 'default', maxUsd: 5, ...over });
  const settled = (id) => new Promise((r) => {
    const on = (j) => j.id === id && !['queued', 'running', 'waiting'].includes(j.status) && (jobs.off('job', on), r(jobs.get(id)));
    jobs.on('job', on);
  });
  return { api, jobs, store, cwd, make, settled, config };
}

test('연결된 API 키만 쓰고, 승인을 받아 파일을 만들고, 비용을 기록한다', async () => {
  const s = await setup((i) => [
    { content: [text('파일을 만들게요.'), tool('Write', { file_path: path.join(s.cwd, 'a.txt'), content: '안녕' })] },
    { content: [text('다 만들었습니다.')] },
  ][i]);
  const asks = [];
  s.jobs.on('ask', ({ job, ask }) => {
    asks.push(ask);
    assert.equal(s.jobs.get(job.id).status, 'waiting');
    assert.equal(fs.existsSync(path.join(s.cwd, 'a.txt')), false, '승인 전에는 파일이 없어야 한다');
    s.jobs.answer(job.id, ask.id, { decision: 'always' });
  });
  const job = s.make();
  const end = await s.settled(job.id);
  assert.equal(end.status, 'done', end.error);
  assert.equal(fs.readFileSync(path.join(s.cwd, 'a.txt'), 'utf8'), '안녕');
  assert.equal(asks.length, 1);
  assert.equal(asks[0].body.add, '안녕');
  assert.ok(asks[0].always, '계속 허용의 범위를 설명해야 한다');
  for (const c of s.api.calls) {
    assert.equal(c.key, KEY);
    assert.equal(c.auth, undefined);
  }
  // 요청 두 번: (1000 × $4 + 1000 × $20) / 100만 = $0.024씩
  assert.ok(end.usd >= 0.047 && end.usd < 0.06, `비용 ${end.usd}`);
  assert.ok(Math.abs(s.store.spentSince(0) - end.usd) < 1e-9);
  assert.ok(s.api.calls.find((c) => isMain(c.body)).body.model === 'claude-opus-5-6');
});

test('이어서 지시하면 같은 대화를 잇고, 앞 비용을 두 번 세지 않는다', async () => {
  const s = await setup((i) => ({ content: [text(i ? '두 번째 답' : '첫 번째 답')] }));
  const job = s.make({ prompt: '첫 지시' });
  const first = (await s.settled(job.id)).usd;
  const again = s.settled(job.id);
  s.jobs.message(job.id, '둘째 지시');
  const end = await again;
  assert.equal(end.status, 'done', end.error);
  const lastCall = s.api.calls.filter((c) => isMain(c.body)).at(-1);
  const sent = JSON.stringify(lastCall.body.messages);
  assert.ok(sent.includes('첫 지시') && sent.includes('첫 번째 답') && sent.includes('둘째 지시'));
  assert.ok(end.usd > first * 1.5 && end.usd < first * 2.5);
});

test('거절하면 실행하지 않고, 이유를 Claude에게 전한다', async () => {
  const s = await setup((i) => [{ content: [tool('Bash', { command: 'touch bad.txt', description: '파일 만들기' })] }, { content: [text('알겠습니다.')] }][i]);
  s.jobs.on('ask', ({ job, ask }) => s.jobs.answer(job.id, ask.id, { decision: 'deny', message: '그건 하지 마' }));
  const job = s.make();
  assert.equal((await s.settled(job.id)).status, 'done');
  assert.equal(fs.existsSync(path.join(s.cwd, 'bad.txt')), false);
  assert.ok(JSON.stringify(s.api.calls.at(-1).body.messages).includes('그건 하지 마'));
});

test('명령이 환경 변수를 출력해도 API 키가 기록에 남지 않는다', async () => {
  const s = await setup((i) => [{ content: [tool('Bash', { command: 'env | grep -i -E "ANTHROPIC|CLAUDE" ; echo end', description: '환경 보기' })] }, { content: [text('끝')] }][i]);
  s.jobs.on('ask', ({ job, ask }) => s.jobs.answer(job.id, ask.id, { decision: 'allow' }));
  const job = s.make();
  assert.equal((await s.settled(job.id)).status, 'done');
  const log = fs.readFileSync(s.store.log(job.id), 'utf8');
  assert.ok(log.includes('end'));
  assert.ok(!log.includes(KEY) && !log.includes('WRONG'));
});

test('질문에 답하면 그 답이 Claude에게 간다', async () => {
  const q = { questions: [{ question: '어떤 색?', header: '색', multiSelect: false, options: [{ label: '빨강', description: '' }, { label: '파랑', description: '' }] }] };
  const s = await setup((i) => [{ content: [tool('AskUserQuestion', q)] }, { content: [text('네')] }][i]);
  s.jobs.on('ask', ({ job, ask }) => {
    assert.equal(ask.kind, 'question');
    s.jobs.answer(job.id, ask.id, { decision: 'allow', answers: { '어떤 색?': '파랑' } });
  });
  const job = s.make();
  assert.equal((await s.settled(job.id)).status, 'done');
  assert.match(JSON.stringify(s.api.calls.at(-1).body.messages), /어떤 색\?.{0,20}파랑/);
});

test('계획 모드: 계획을 보여주고, 승인하면 실행 단계로 넘어간다', async () => {
  const s = await setup((i, body) => {
    if (i === 0) {
      const m = JSON.stringify(body.messages).match(/(\/[^"\\ `]+\/plans\/[^"\\ `]+\.md)/);
      s.planFile = m?.[1];
      return { content: [tool('Write', { file_path: s.planFile || '/tmp/x.md', content: '# 계획\n1. 파일 만들기' })] };
    }
    return [null, { content: [tool('ExitPlanMode', {})] }, { content: [text('시작합니다')] }][i];
  });
  const kinds = [];
  s.jobs.on('ask', ({ job, ask }) => {
    kinds.push(ask.kind);
    if (ask.kind === 'plan') s.plan = ask.body.text;
    s.jobs.answer(job.id, ask.id, { decision: 'allow' });
  });
  const job = s.make({ mode: 'plan' });
  const end = await s.settled(job.id);
  assert.equal(end.status, 'done', end.error);
  assert.ok(kinds.includes('plan'));
  assert.match(s.plan, /파일 만들기/);
  assert.equal(end.mode, 'default');
});

test('멈추면 바로 끝나고, 쓴 비용은 남는다', async () => {
  const s = await setup((i) => [{ content: [tool('Bash', { command: 'touch t.txt && sleep 30', description: '기다리기' })] }, { content: [text('끝')] }][i]);
  s.jobs.on('ask', ({ job, ask }) => {
    s.jobs.answer(job.id, ask.id, { decision: 'allow' });
    setTimeout(() => s.jobs.stop(job.id), 800);
  });
  const job = s.make();
  const t = Date.now();
  const end = await s.settled(job.id);
  assert.equal(end.status, 'stopped');
  assert.ok(Date.now() - t < 20_000);
  assert.ok(end.usd > 0.02, `비용 ${end.usd}`);
});

test('작업 한도를 넘으면 멈춘다', async () => {
  const s = await setup((i) => ({ content: [tool('Glob', { pattern: `*.${i}` })] }));
  const job = s.make({ maxUsd: 0.06 });
  const end = await s.settled(job.id);
  assert.equal(end.status, 'budget', end.error);
  assert.ok(end.usd < 0.12, `비용 ${end.usd}`);
});

test('작업 중에 보낸 지시가 같은 실행에 들어간다', async () => {
  const s = await setup(async (i, _b) => {
    if (i === 0) return { content: [tool('Bash', { command: 'touch t.txt && sleep 1', description: '잠깐' })] };
    return { content: [text(`답 ${i}`)] };
  });
  s.jobs.on('ask', ({ job, ask }) => {
    s.jobs.answer(job.id, ask.id, { decision: 'allow' });
    setTimeout(() => s.jobs.message(job.id, '중간 지시입니다'), 200);
  });
  const job = s.make();
  assert.equal((await s.settled(job.id)).status, 'done');
  assert.ok(JSON.stringify(s.api.calls.filter((c) => isMain(c.body)).at(-1).body.messages).includes('중간 지시입니다'));
});

test('크레딧이 떨어지면 한국어로 알려준다', async () => {
  const s = await setup(() => ({ status: 400, error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }));
  const job = s.make();
  const end = await s.settled(job.id);
  assert.equal(end.status, 'error');
  assert.match(end.error, /크레딧 잔액이 부족/);
});
