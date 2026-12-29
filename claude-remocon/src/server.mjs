// 화면을 제공하고 휴대폰의 명령을 받는 웹 서버.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { WebSocketServer } from 'ws';
import { Files, inside } from './files.mjs';
import { EFFORTS, MODELS, MODES } from './models.mjs';
import { addresses } from './net.mjs';

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.csv': 'text/plain; charset=utf-8',
};
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const fail = (status, msg) => Object.assign(new Error(msg), { status });
const num = (v, min, max, name) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw fail(400, `${name} 값은 ${min}~${max} 사이여야 합니다.`);
  return n;
};
const text = (v, max, name) => {
  if (typeof v !== 'string' || !v.trim()) throw fail(400, `${name}을(를) 입력하세요.`);
  if (v.length > max) throw fail(413, `${name}이(가) 너무 깁니다.`);
  return v.trim();
};

export function createServer({ config, auth, jobs, demo = false }) {
  const files = new Files(config);
  const tickets = new Map(); // 미리보기 표 -> { root, exp }
  const sockets = new Set();
  const cookieName = `remocon_${config.data.port}`;
  const ctx = { tunnel: null };

  const deviceOf = (req) => {
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(cookieName + '='));
    return raw ? auth.check(raw.slice(cookieName.length + 1)) : null;
  };
  // 다른 웹사이트가 이 서버로 몰래 명령을 보내지 못하게 한다.
  const sameOrigin = (req) => {
    try {
      return new URL(req.headers.origin).host === req.headers.host;
    } catch {
      return false;
    }
  };
  const settings = () => {
    const { creditUsd, monthlyCapUsd, billingDay, parallel } = config.data;
    return { creditUsd, monthlyCapUsd, billingDay, parallel };
  };

  const routes = {
    'GET /api/state': (_b, _q, dev) => ({
      jobs: jobs.list(), usage: jobs.usage(), settings: settings(), roots: files.roots(), models: MODELS.map(({ id, name, hint }) => ({ id, name, hint })),
      templates: config.data.templates, device: { id: dev.id, name: dev.name }, demo, host: ctx.hostname,
    }),
    'POST /api/jobs': (b) => {
      const model = MODELS.find((m) => m.id === b.model)?.id;
      if (!model || !EFFORTS.includes(b.effort) || !MODES.includes(b.mode)) throw fail(400, '모델이나 실행 방식이 올바르지 않습니다.');
      const job = jobs.create({
        prompt: text(b.prompt, 200_000, '할 일'), title: String(b.title || '').slice(0, 80), cwd: files.folder(b.cwd),
        model, effort: b.effort, mode: b.mode, maxUsd: num(b.maxUsd, 0.05, 1000, '작업당 한도'),
      });
      return { id: job.id };
    },
    'GET /api/job': (_b, q) => ({ job: jobs.view(jobs.get(q.get('id'))), events: jobs.store.events(q.get('id'), Number(q.get('after')) || 0) }),
    'POST /api/job/message': (b) => jobs.message(b.id, text(b.text, 200_000, '지시')),
    'POST /api/job/stop': (b) => jobs.stop(b.id),
    'POST /api/job/remove': (b) => jobs.remove(b.id),
    'POST /api/job/answer': (b) => {
      if (!['allow', 'always', 'deny'].includes(b.decision)) throw fail(400, '올바르지 않은 응답입니다.');
      const answers = b.answers && typeof b.answers === 'object' ? Object.fromEntries(Object.entries(b.answers).map(([k, v]) => [k, String(v)])) : undefined;
      jobs.answer(b.id, b.askId, { decision: b.decision, message: b.message ? String(b.message).slice(0, 4000) : undefined, answers });
    },
    'GET /api/fs': (_b, q) => files.list(q.get('path')),
    'POST /api/fs/mkdir': (b) => ({ path: files.mkdir(b.path, b.name) }),
    'GET /api/file': (_b, q) => files.read(q.get('path')),
    'POST /api/preview': (b) => {
      const real = files.resolve(b.path);
      const cwd = jobs.get(b.id).cwd;
      const root = inside(cwd, real) ? cwd : path.dirname(real);
      const now = Date.now();
      for (const [k, t] of tickets) if (t.exp < now) tickets.delete(k);
      const ticket = randomBytes(18).toString('base64url');
      tickets.set(ticket, { root, exp: now + 3_600_000 });
      return { url: `/p/${ticket}/${path.relative(root, real).split(path.sep).map(encodeURIComponent).join('/')}` };
    },
    'POST /api/templates': (b) => {
      const name = text(b.name, 40, '양식 이름');
      const blocks = (Array.isArray(b.blocks) ? b.blocks : []).slice(0, 20).map((x) => ({ type: String(x.type).slice(0, 20), text: String(x.text || '').slice(0, 20_000) }));
      const templates = [...config.data.templates.filter((t) => t.name !== name), { name, blocks }].slice(-50);
      config.update({ templates });
      return { templates };
    },
    'POST /api/templates/remove': (b) => {
      config.update({ templates: config.data.templates.filter((t) => t.name !== b.name) });
      return { templates: config.data.templates };
    },
    'POST /api/settings': (b) => {
      config.update({
        creditUsd: num(b.creditUsd, 1, 100_000, '월 크레딧'), monthlyCapUsd: num(b.monthlyCapUsd, 0, 100_000, '월 사용 한도'),
        billingDay: Math.round(num(b.billingDay, 1, 31, '결제일')), parallel: Math.round(num(b.parallel, 1, 6, '동시 실행')),
      });
      broadcast({ type: 'settings', settings: settings(), usage: jobs.usage() });
      jobs.pump();
    },
    'GET /api/devices': (_b, _q, dev) => ({ devices: config.data.devices.map(({ hash, ...d }) => ({ ...d, me: d.id === dev.id })) }),
    'POST /api/devices/invite': async () => {
      const code = auth.invite();
      const links = await Promise.all(
        addresses(ctx.port, ctx.tunnel).map(async (a) => ({ ...a, qr: await QRCode.toString(`${a.url}/#pair=${code}`, { type: 'svg', margin: 2 }) })),
      );
      return { links };
    },
    'POST /api/devices/remove': (b) => {
      auth.revoke(b.id);
      for (const s of sockets) if (s.deviceId === b.id) s.close(4001);
    },
  };

  async function readBody(req) {
    let size = 0;
    const chunks = [];
    for await (const c of req) {
      if ((size += c.length) > 1_000_000) throw fail(413, '보낸 내용이 너무 큽니다.');
      chunks.push(c);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') || {};
    } catch {
      throw fail(400, '요청 형식이 올바르지 않습니다.');
    }
  }
  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body ?? { ok: true }));
  };
  const sendFile = (res, file, headers) => {
    const s = fs.createReadStream(file);
    s.on('error', () => (res.headersSent ? res.destroy() : json(res, 404, { error: '파일이 없습니다.' })));
    s.on('open', () => {
      res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', ...headers });
      s.pipe(res);
    });
  };

  // 만들어진 웹페이지 미리보기. 격리된 출처로 열어서 그 안의 스크립트가 리모컨을 조작하지 못하게 한다.
  function preview(res, pathname) {
    const [, , ticket, ...rest] = pathname.split('/');
    const t = tickets.get(ticket);
    if (!t || t.exp < Date.now()) return json(res, 403, { error: '미리보기 시간이 지났습니다. 다시 열어 주세요.' });
    const rel = rest.map(decodeURIComponent).join('/');
    if (rel.split(/[\\/]/).some((s) => s.startsWith('.'))) return json(res, 403, { error: '열 수 없는 파일입니다.' });
    let file = files.resolve(path.join(t.root, rel));
    if (!inside(fs.realpathSync(t.root), file)) return json(res, 403, { error: '열 수 없는 파일입니다.' });
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
    sendFile(res, file, { 'content-security-policy': 'sandbox allow-scripts allow-pointer-lock allow-modals', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://x');
      if (url.pathname.startsWith('/p/') && req.method === 'GET') return preview(res, url.pathname);
      if (url.pathname.startsWith('/api/')) {
        if (req.method !== 'GET' && !sameOrigin(req)) throw fail(403, '다른 사이트에서 온 요청은 받지 않습니다.');
        const body = req.method === 'POST' ? await readBody(req) : {};
        if (url.pathname === '/api/pair' && req.method === 'POST') {
          const { device, cookie } = auth.pair(body.code, body.name);
          server.emit('paired', device);
          const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
          return json(res, 200, { ok: true }, { 'set-cookie': `${cookieName}=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000${secure}` });
        }
        const dev = deviceOf(req);
        if (!dev) throw fail(401, '등록되지 않은 기기입니다.');
        const route = routes[`${req.method} ${url.pathname}`];
        if (!route) throw fail(404, '없는 주소입니다.');
        return json(res, 200, await route(body, url.searchParams, dev));
      }
      if (req.method !== 'GET') throw fail(405, '지원하지 않는 요청입니다.');
      const file = path.join(PUBLIC, url.pathname === '/' ? 'index.html' : path.normalize(decodeURIComponent(url.pathname)));
      if (!inside(PUBLIC, file)) throw fail(404, '없는 주소입니다.');
      sendFile(res, file, { 'content-security-policy': CSP, 'cache-control': 'no-cache' });
    } catch (e) {
      if (!e.status) console.error(e);
      if (res.headersSent) return res.destroy();
      json(res, e.status || (e instanceof URIError ? 400 : 500), { error: e.status ? e.message : 'PC 프로그램에서 오류가 났습니다. 터미널을 확인하세요.' });
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  server.on('upgrade', (req, socket, head) => {
    const dev = sameOrigin(req) && req.url === '/ws' && deviceOf(req);
    if (!dev) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.deviceId = dev.id;
      ws.alive = true;
      sockets.add(ws);
      ws.on('pong', () => (ws.alive = true));
      ws.on('error', () => {});
      ws.on('close', () => sockets.delete(ws));
    });
  });
  const beat = setInterval(() => {
    for (const s of sockets) {
      if (!s.alive) s.terminate();
      s.alive = false;
      s.ping();
    }
  }, 25_000);
  beat.unref();
  server.on('close', () => clearInterval(beat));

  function broadcast(msg) {
    const s = JSON.stringify(msg);
    for (const ws of sockets) if (ws.readyState === 1) ws.send(s);
  }
  jobs.on('job', (job) => broadcast({ type: 'job', job, usage: jobs.usage() }));
  jobs.on('event', ({ id, event }) => broadcast({ type: 'event', id, event }));
  jobs.on('delta', ({ id, text: t }) => broadcast({ type: 'delta', id, text: t }));
  jobs.on('removed', (id) => broadcast({ type: 'removed', id }));

  server.ctx = ctx;
  server.closeSockets = () => sockets.forEach((s) => s.terminate());
  return server;
}
