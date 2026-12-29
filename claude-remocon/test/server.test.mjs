import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { Auth } from '../src/auth.mjs';
import { billingCycle, Config } from '../src/config.mjs';
import { DemoEngine } from '../src/engine-demo.mjs';
import { Jobs } from '../src/jobs.mjs';
import { createServer } from '../src/server.mjs';
import { Store } from '../src/store.mjs';

process.env.REMOCON_DEMO_SPEED = '0.02';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'remocon-web-'));
const work = path.join(home, 'work');
let base, cookie, auth, jobs, server, config;

before(async () => {
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(home, 'secret.txt'), '비밀');
  fs.writeFileSync(path.join(work, '.env'), 'X=1');
  fs.symlinkSync(home, path.join(work, 'link'));
  config = new Config(path.join(home, 'data'));
  config.update({ folders: [work], apiKey: 'sk-ant-test-KEY' });
  auth = new Auth(config);
  jobs = new Jobs({ config, store: new Store(config.dir), engine: new DemoEngine() });
  server = createServer({ config, auth, jobs });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  server.ctx.port = server.address().port;
});
after(() => {
  server.closeSockets();
  server.closeAllConnections();
  server.close();
  fs.rmSync(home, { recursive: true, force: true });
});
const call = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, headers: { ...(cookie ? { cookie } : {}), ...(method === 'POST' ? { origin: base } : {}), ...headers }, body: body && JSON.stringify(body) });
  return { status: r.status, data: await r.json().catch(() => null), headers: r.headers };
};
const spec = (over = {}) => ({ prompt: '해줘', cwd: work, model: 'claude-opus-5-6', effort: 'medium', mode: 'default', maxUsd: 1, ...over });

test('등록하지 않은 기기는 아무것도 할 수 없다', async () => {
  assert.equal((await call('GET', '/api/state')).status, 401);
  assert.equal((await call('POST', '/api/jobs', spec())).status, 401);
  assert.equal((await call('POST', '/api/pair', { code: 'nope' })).status, 403);
});

test('등록 코드는 한 번만 쓸 수 있다', async () => {
  const code = auth.invite();
  const r = await call('POST', '/api/pair', { code, name: '폰' });
  assert.equal(r.status, 200);
  const set = r.headers.get('set-cookie');
  assert.match(set, /HttpOnly; SameSite=Strict/);
  assert.equal((await call('POST', '/api/pair', { code })).status, 403);
  cookie = set.split(';')[0];
  const s = await call('GET', '/api/state');
  assert.equal(s.status, 200);
  assert.ok(!JSON.stringify(s.data).includes('sk-ant'), '키가 화면으로 나가면 안 된다');
});

test('다른 사이트에서 보낸 명령과 소켓은 거절한다', async () => {
  for (const origin of ['http://evil.example', 'null'])
    assert.equal((await call('POST', '/api/jobs', spec(), { origin })).status, 403);
  const open = (headers) => new Promise((r) => {
    const w = new WebSocket(base.replace('http', 'ws') + '/ws', { headers });
    w.on('open', () => (w.close(), r(true)));
    w.on('error', () => r(false));
  });
  assert.equal(await open({ cookie, origin: 'http://evil.example' }), false);
  assert.equal(await open({ origin: base }), false);
  assert.equal(await open({ cookie, origin: base }), true);
});

test('허용한 폴더 밖은 볼 수도, 작업할 수도 없다', async () => {
  const q = (p) => call('GET', `/api/file?path=${encodeURIComponent(p)}`);
  assert.equal((await q(path.join(home, 'secret.txt'))).status, 403);
  assert.equal((await q(path.join(work, '..', 'secret.txt'))).status, 403);
  assert.equal((await q(path.join(work, 'link', 'secret.txt'))).status, 403);
  assert.equal((await call('POST', '/api/jobs', spec({ cwd: home }))).status, 403);
  assert.equal((await call('POST', '/api/jobs', spec({ mode: 'bypassPermissions' }))).status, 400);
  assert.equal((await call('POST', '/api/fs/mkdir', { path: work, name: '../x' })).status, 400);
  assert.equal((await fetch(`${base}/..%2fpackage.json`)).status, 404);
});

test('작업을 만들고 승인해서 끝까지 간 뒤 결과를 미리 본다', async () => {
  const { data } = await call('POST', '/api/jobs', spec());
  for (let i = 0; i < 200; i++) {
    const { job } = (await call('GET', `/api/job?id=${data.id}`)).data;
    for (const a of job.asks) await call('POST', '/api/job/answer', { id: job.id, askId: a.id, decision: 'allow', answers: { '페이지 배경색은 어떤 게 좋을까요?': '노란색' } });
    if (job.status === 'done') break;
    await new Promise((r) => setTimeout(r, 20));
  }
  const { job, events } = (await call('GET', `/api/job?id=${data.id}`)).data;
  assert.equal(job.status, 'done');
  assert.deepEqual(events.map((e) => e.seq), events.map((_, i) => i + 1));
  assert.ok(job.usd > 0);
  const { url } = (await call('POST', '/api/preview', { id: job.id, path: job.files[0] })).data;
  const page = await fetch(base + url);
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  const dir = url.slice(0, url.lastIndexOf('/'));
  for (const p of ['/.env', '/link/secret.txt', '/..%2f..%2fsecret.txt']) assert.equal((await fetch(base + dir + p)).status, 403, p);
});

test('월 한도에 닿으면 새 작업을 시작하지 않고, 작업을 지워도 사용액은 남는다', async () => {
  const before = jobs.usage().spentUsd;
  for (const j of jobs.list()) await call('POST', '/api/job/remove', { id: j.id });
  assert.equal(jobs.usage().spentUsd, before);
  assert.ok(before > 0);
  await call('POST', '/api/settings', { creditUsd: 200, monthlyCapUsd: before, billingDay: 1, parallel: 2 });
  const { data } = await call('POST', '/api/jobs', spec());
  assert.equal(jobs.get(data.id).status, 'error');
  assert.match(jobs.get(data.id).error, /한도/);
});

test('동시에 여러 작업을 해도 월 한도를 넘겨 예약하지 않는다', async () => {
  const seen = [];
  const slow = { start: (j, run) => (seen.push(run.maxUsd), { done: new Promise(() => {}), push: () => true, stop() {} }) };
  const c = new Config(path.join(home, 'data2'));
  c.update({ monthlyCapUsd: 8, parallel: 3 });
  const js = new Jobs({ config: c, store: new Store(c.dir), engine: slow });
  for (const d of ['a', 'b', 'c']) js.create(spec({ cwd: `/x/${d}`, maxUsd: 5 }));
  assert.deepEqual(seen, [5, 3]);
  js.create(spec({ cwd: '/x/a' }));
  assert.equal(js.live.size, 2);
});

test('기기 연결을 끊으면 바로 막힌다', async () => {
  const { devices } = (await call('GET', '/api/devices')).data;
  assert.ok(!JSON.stringify(devices).includes('hash'));
  await call('POST', '/api/devices/remove', { id: devices[0].id });
  assert.equal((await call('GET', '/api/state')).status, 401);
});

test('결제 주기 계산', () => {
  const f = (d, now) => Object.values(billingCycle(d, new Date(now))).map((x) => `${x.getMonth() + 1}/${x.getDate()}`);
  assert.deepEqual(f(15, '2026-12-29T00:00'), ['12/15', '1/15']);
  assert.deepEqual(f(15, '2027-01-03T00:00'), ['12/15', '1/15']);
  assert.deepEqual(f(31, '2027-02-28T10:00'), ['2/28', '3/31']);
  assert.deepEqual(f(31, '2027-02-27T10:00'), ['1/31', '2/28']);
});
