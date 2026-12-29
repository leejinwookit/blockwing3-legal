#!/usr/bin/env node
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { Auth } from '../src/auth.mjs';
import { Config } from '../src/config.mjs';
import { explainError } from '../src/describe.mjs';
import { Jobs } from '../src/jobs.mjs';
import { addresses, openTunnel } from '../src/net.mjs';
import { createServer } from '../src/server.mjs';
import { Store } from '../src/store.mjs';
import { askSecret, attachTerminal, bold, dim, green, printInvite, red, yellow } from '../src/terminal.mjs';

const HELP = `클로드 리모컨

  npm start                     켜기 (처음이면 설정부터)
  npm start -- --tunnel         집 밖에서도 접속할 임시 https 주소 만들기 (cloudflared 필요)
  npm start -- --local          이 PC에서만 접속
  npm run demo                  크레딧 없이 화면 체험
  npm run doctor                API 키 등록과 점검
  node bin/remocon.mjs folder <경로>   휴대폰에서 작업할 수 있는 폴더 추가
  node bin/remocon.mjs folders         허용한 폴더 보기`;

async function checkKey(apiKey) {
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  // 모델 목록 조회는 토큰을 쓰지 않는다.
  await new Anthropic({ apiKey, authToken: null, maxRetries: 1, timeout: 20_000, baseURL: process.env.REMOCON_API_BASE_URL || 'https://api.anthropic.com' }).models.list({ limit: 1 });
}
async function setupKey(config) {
  console.log(`
${bold('월 200달러 크레딧을 쓰려면')}
  1. claude.ai > 설정 > 결제 > API 크레딧 에서 콘솔 조직을 연결합니다. (플랜 가입 후 7일부터)
  2. ${bold('연결한 바로 그 조직')}으로 platform.claude.com 에 들어가 API 키를 만듭니다.
  3. 만든 키를 아래에 붙여넣습니다. 이 PC의 ${config.file} 에만 저장됩니다.
`);
  for (;;) {
    const key = await askSecret('API 키: ');
    if (!key.startsWith('sk-ant-')) {
      console.log(red('sk-ant- 로 시작하는 키를 붙여넣으세요.'));
      continue;
    }
    try {
      await checkKey(key);
    } catch (e) {
      if (e.status === 401 || e.status === 403) {
        console.log(red('Claude가 이 키를 거절했습니다. 키 전체를 복사했는지 확인하고 다시 붙여넣으세요.'));
        continue;
      }
      console.log(yellow(`키를 저장했지만 점검하지는 못했습니다: ${explainError(e.message)}`));
    }
    config.update({ apiKey: key });
    console.log(green('키를 저장했습니다.'));
    return;
  }
}
function addFolder(config, p) {
  const full = path.resolve(p.replace(/^~(?=$|[\\/])/, os.homedir()));
  fs.mkdirSync(full, { recursive: true });
  if (!config.data.folders.includes(full)) config.update({ folders: [...config.data.folders, full] });
  console.log(green(`작업 폴더: ${full}`));
}
async function setupFolder(config) {
  const def = path.join(os.homedir(), 'claude-work');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const p = await rl.question(`휴대폰에서 작업할 폴더 (그냥 Enter: ${def}): `);
  rl.close();
  addFolder(config, p.trim() || def);
}
function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(cmd, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}

async function start(opt) {
  const demoDir = path.join(os.tmpdir(), 'claude-remocon-demo');
  const config = new Config(opt.demo ? process.env.REMOCON_HOME || demoDir : undefined);
  if (opt.demo) {
    if (!config.data.folders.length) addFolder(config, path.join(config.dir, 'work'));
  } else {
    if (!config.data.apiKey) await setupKey(config);
    if (!config.data.folders.length) await setupFolder(config);
  }
  if (opt.port) config.data.port = Number(opt.port);

  const { ClaudeEngine } = opt.demo ? {} : await import('../src/engine.mjs');
  const { DemoEngine } = opt.demo ? await import('../src/engine-demo.mjs') : {};
  const store = new Store(config.dir);
  const jobs = new Jobs({ config, store, engine: opt.demo ? new DemoEngine() : new ClaudeEngine({ config }) });
  const auth = new Auth(config);
  const server = createServer({ config, auth, jobs, demo: opt.demo });
  const { port } = config.data;
  Object.assign(server.ctx, { port, hostname: os.hostname() });
  await new Promise((resolve, reject) => {
    server.once('error', (e) => reject(e.code === 'EADDRINUSE' ? new Error(`${port}번 포트를 이미 쓰고 있습니다. 리모컨이 벌써 켜져 있는지 확인하거나 --port 7421 처럼 다른 번호로 켜세요.`) : e));
    server.listen(port, opt.local ? '127.0.0.1' : '0.0.0.0', resolve);
  });
  attachTerminal(jobs);
  server.on('paired', (d) => console.log(green(`기기가 연결됐습니다: ${d.name}`)));

  let tunnel;
  if (opt.tunnel) {
    console.log('외부 접속 주소를 만드는 중...');
    try {
      tunnel = await openTunnel(port);
      server.ctx.tunnel = tunnel.url;
    } catch (e) {
      console.log(red(e.message));
    }
  }
  const addrs = () => (opt.local ? (tunnel ? [{ url: tunnel.url, label: '터널' }] : []) : addresses(port, tunnel?.url));

  console.log(`\n${bold('클로드 리모컨이 켜졌습니다')}  http://localhost:${port}`);
  if (!opt.local || tunnel) await printInvite(auth, addrs());
  console.log(dim('p: 새 QR   b: 이 PC 브라우저로 열기   q: 끄기   (이 창을 닫으면 작업도 멈춥니다)\n'));
  const openHere = () => openBrowser(`http://localhost:${port}/#pair=${auth.invite()}`);
  if (process.stdin.isTTY && !opt['no-open']) openHere();

  let quitting = false;
  const quit = async () => {
    if (quitting) process.exit(1);
    quitting = true;
    if (jobs.live.size) console.log('실행 중인 작업을 멈추는 중... (바로 끄려면 한 번 더)');
    await jobs.stopAll();
    tunnel?.close();
    process.exit(0);
  };
  process.on('SIGINT', quit);
  process.on('SIGTERM', quit);
  if (process.stdin.isTTY) {
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    process.stdin.on('data', (k) => {
      if (k === 'q' || k === '\x03') quit();
      else if (k === 'p') printInvite(auth, addrs());
      else if (k === 'b') openHere();
    });
  }
}

async function doctor() {
  const config = new Config();
  console.log(`설정 파일: ${config.file}`);
  if (config.data.apiKey) {
    try {
      await checkKey(config.data.apiKey);
      console.log(green('API 키가 작동합니다.') + ' 크레딧 잔액은 콘솔 Billing 화면에서 확인하세요: https://platform.claude.com/spending/billing');
    } catch (e) {
      console.log(red(explainError(e.message)));
      if (e.status === 401 || e.status === 403) await setupKey(config);
    }
  } else await setupKey(config);
  console.log(`작업 폴더: ${config.data.folders.join(', ') || '없음'}`);
  if (process.env.ANTHROPIC_API_KEY) console.log(yellow('참고: 이 PC에 ANTHROPIC_API_KEY 환경 변수가 따로 있습니다. 리모컨은 그 값을 쓰지 않고 저장된 키만 씁니다.'));
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { demo: { type: 'boolean' }, tunnel: { type: 'boolean' }, local: { type: 'boolean' }, 'no-open': { type: 'boolean' }, port: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [cmd = 'start', arg] = positionals;
  if (values.help) console.log(HELP);
  else if (cmd === 'start') await start(values);
  else if (cmd === 'doctor') await doctor();
  else if (cmd === 'folder' && arg) addFolder(new Config(), arg);
  else if (cmd === 'folders') console.log(new Config().data.folders.join('\n') || '아직 없습니다.');
  else console.log(HELP);
} catch (e) {
  console.error(red(e.message));
  process.exitCode = 1;
}
