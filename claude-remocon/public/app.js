import { BLOCKS, STARTERS, compose } from './blocks.js';
import { h, icon, markdown } from './dom.js';

const $app = document.getElementById('app');
const STATUS = { queued: '차례 기다리는 중', running: '작업 중', waiting: '확인 필요', done: '완료', error: '오류로 멈춤', stopped: '멈춤', budget: '작업 한도 도달' };
const MODES = [
  ['default', '물어보고 하기', '파일을 바꾸거나 명령을 실행하기 전에 매번 확인을 받습니다.'],
  ['acceptEdits', '파일은 알아서', '작업 폴더 안의 파일은 바로 고치고, 명령 실행 등은 확인을 받습니다.'],
  ['plan', '계획부터', '아무것도 바꾸지 않고 계획을 먼저 보여줍니다. 승인하면 시작합니다.'],
];
const EFFORT = { low: '가볍게', medium: '보통', high: '꼼꼼히', xhigh: '아주 꼼꼼히', max: '최대' };
const usd = (n) => `$${(n || 0).toFixed(2)}`;
const base = (p) => p.split(/[\\/]/).filter(Boolean).pop() || p;
const relTo = (root, p) => (p.startsWith(root) ? p.slice(root.length).replace(/^[\\/]/, '') : p);
const span = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}초` : s < 3600 ? `${Math.floor(s / 60)}분 ${s % 60}초` : `${Math.floor(s / 3600)}시간 ${Math.floor((s % 3600) / 60)}분`;
};
const day = (ms) => new Date(ms).toLocaleDateString('ko-KR', { month: 'long', day: 'numeric' });

let S = null; // 서버 상태
let view = null; // 열려 있는 작업 화면
let online = true;

/* ---------- 통신 ---------- */
async function api(method, url, body) {
  let r;
  try {
    r = await fetch(url, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body ? JSON.stringify(body) : method === 'POST' ? '{}' : undefined });
  } catch {
    throw new Error('PC와 연결이 끊겼습니다.');
  }
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) gate();
  if (!r.ok) throw Object.assign(new Error(data.error || '요청에 실패했습니다.'), { status: r.status });
  return data;
}
const get = (u) => api('GET', u);
const post = (u, b) => api('POST', u, b);
let toastTimer;
function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.textContent = ''), 4500);
}
/** 버튼을 누르는 동안 두 번 눌리지 않게 막고, 실패하면 이유를 보여준다. */
const act = (fn) => async (ev) => {
  const btn = ev?.currentTarget;
  if (btn) btn.disabled = true;
  try {
    await fn(ev);
  } catch (e) {
    toast(e.message);
  } finally {
    if (btn) btn.disabled = false;
  }
};

let ws;
let retry = 0;
let wsTimer;
function connect() {
  clearTimeout(wsTimer);
  if (ws && ws.readyState < 2) return;
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = async () => {
    retry = 0;
    setOnline(true);
    try {
      S = await get('/api/state');
      side();
      if (view) await view.sync();
    } catch (e) {
      toast(e.message);
    }
  };
  ws.onclose = (e) => {
    if (!S) return;
    if (e.code === 4001) return gate();
    setOnline(false);
    wsTimer = setTimeout(connect, Math.min(10_000, 800 * 2 ** retry++));
  };
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (!S) return;
    if (d.type === 'job') {
      const i = S.jobs.findIndex((j) => j.id === d.job.id);
      const old = S.jobs[i];
      if (i < 0) S.jobs.unshift(d.job);
      else S.jobs[i] = d.job;
      S.usage = d.usage;
      if (d.job.status === 'waiting' && old?.status !== 'waiting') navigator.vibrate?.([80, 60, 80]);
      side();
      if (view?.id === d.job.id) view.job(d.job);
    } else if (d.type === 'event' && view?.id === d.id) view.event(d.event);
    else if (d.type === 'delta' && view?.id === d.id) view.delta(d.text);
    else if (d.type === 'removed') {
      S.jobs = S.jobs.filter((j) => j.id !== d.id);
      side();
      if (view?.id === d.id) go('');
    } else if (d.type === 'settings') {
      Object.assign(S, { settings: d.settings, usage: d.usage });
      side();
    }
  };
}
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && S && (ws?.readyState === 1 ? view?.sync().catch(() => {}) : connect()));
function setOnline(v) {
  online = v;
  const b = document.getElementById('offline');
  if (b) b.hidden = v;
}

/* ---------- 틀 ---------- */
const go = (hash) => (location.hash = hash ? `#/${hash}` : '#/');
function layout() {
  $app.replaceChildren(
    h('div', { class: 'shell' }, h('nav', { class: 'side', id: 'side', 'aria-label': '작업 목록' }), h('main', { class: 'main', id: 'main' })),
  );
  side();
  route();
}
function side() {
  const el = document.getElementById('side');
  if (!el) return;
  const top = el.querySelector('.jobs')?.scrollTop || 0;
  const { spentUsd, creditUsd, monthlyCapUsd, end } = S.usage;
  const left = Math.max(0, creditUsd - spentUsd);
  const gone = Math.min(100, Math.round((spentUsd / creditUsd) * 100));
  const capAt = Math.round((monthlyCapUsd / creditUsd) * 100);
  const waiting = S.jobs.filter((j) => j.status === 'waiting').length;
  document.title = waiting ? `(${waiting}) 확인 필요 · 클로드 리모컨` : '클로드 리모컨';
  el.replaceChildren(...[
    h('div', { class: 'banner', id: 'offline', hidden: online }, 'PC와 연결이 끊겨 다시 연결하는 중입니다'),
    S.demo && h('div', { class: 'banner demo' }, '체험 모드: 실제로 실행하지 않고 크레딧도 쓰지 않습니다'),
    h('section', { class: 'credit' },
      h('div', { class: 'credit-top' },
        h('div', {}, h('small', {}, '남은 크레딧 (이 프로그램 기준)'), h('b', {}, usd(left))),
        h('button', { class: 'icon-btn', 'aria-label': '설정', onclick: () => go('settings') }, icon('gear'))),
      h('div', { class: 'ticks', role: 'img', 'aria-label': `크레딧 ${usd(creditUsd)} 중 ${usd(spentUsd)} 사용` },
        Array.from({ length: 100 }, (_, i) => h('i', { class: i < gone ? 'gone' : i >= capAt ? 'over' : '' }))),
      h('p', {}, `${usd(spentUsd)} 사용 · ${day(end)}에 새로 채워짐`)),
    h('div', { class: 'jobs' },
      S.jobs.length
        ? S.jobs.map((j) =>
            h('button', { class: 'job', 'aria-current': String(view?.id === j.id), onclick: () => go(`job/${j.id}`) },
              h('span', { class: `dot ${j.status}` }), h('span', { class: 'name' }, j.title), h('span', { class: 'cost' }, usd(j.usd + j.liveUsd)),
              h('span', { class: `sub ${j.status === 'waiting' ? 'call' : ''}` },
                j.status === 'waiting' ? `확인 필요 · ${j.asks[0]?.label || ''}` : j.status === 'running' ? j.step || '작업 중' : `${STATUS[j.status]} · ${base(j.cwd)}`)))
        : h('p', { class: 'empty' }, '아직 작업이 없습니다. 새 작업을 만들면 여기에서 진행 상황을 볼 수 있습니다.')),
    h('div', { class: 'side-foot' }, h('button', { class: 'btn main-act wide', onclick: () => go('new') }, '새 작업')),
  ].filter(Boolean));
  el.querySelector('.jobs').scrollTop = top;
}
function route() {
  if (!S) return;
  const [name, id] = location.hash.replace(/^#\/?/, '').split('/');
  const main = document.getElementById('main');
  view = null;
  document.querySelector('.shell').dataset.view = name || 'list';
  main.scrollTop = 0;
  if (name === 'job') detail(main, id);
  else if (name === 'settings') settings(main);
  else composer(main);
  side();
}
addEventListener('hashchange', route);
const backBtn = () => h('button', { class: 'icon-btn back', 'aria-label': '목록으로', onclick: () => go('') }, icon('back'));

/* ---------- 새 작업 ---------- */
const DRAFT = 'remocon-draft';
function loadDraft() {
  const d = { blocks: [{ type: 'task', text: '' }], cwd: '', model: S.models[0].id, effort: 'medium', mode: 'default', maxUsd: 5 };
  try {
    Object.assign(d, JSON.parse(localStorage.getItem(DRAFT)));
  } catch {
    // 저장된 초안이 깨졌으면 새로 시작
  }
  if (!S.models.some((m) => m.id === d.model)) d.model = S.models[0].id;
  if (!S.roots.some((r) => d.cwd.startsWith(r.path))) d.cwd = S.roots[0]?.path || '';
  return d;
}
function composer(main) {
  const D = loadDraft();
  const save = () => localStorage.setItem(DRAFT, JSON.stringify(D));
  const $blocks = h('div', { class: 'blocks' });
  const $add = h('div', { class: 'chips' });
  const $starters = h('div', { class: 'chips' });
  const $preview = h('div', { class: 'preview', hidden: true });
  const $folder = h('span');
  const $modeHint = h('p', { class: 'muted' });
  const refresh = () => {
    save();
    $preview.textContent = compose(D.blocks) || '아직 적은 내용이 없습니다.';
  };
  const drawFolder = () => $folder.replaceChildren(D.cwd ? h('strong', {}, base(D.cwd)) : '폴더를 고르세요', h('div', { class: 'muted' }, D.cwd));
  const move = (i, by) => {
    const [x] = D.blocks.splice(i, 1);
    D.blocks.splice(i + by, 0, x);
    draw();
  };
  function draw(focus) {
    $blocks.replaceChildren(
      ...D.blocks.map((b, i) => {
        const t = BLOCKS[b.type];
        const area = h('textarea', { 'aria-label': t.name, placeholder: t.hint, rows: b.type === 'task' ? 4 : 2, oninput: (e) => ((b.text = e.target.value), refresh()) });
        area.value = b.text;
        return h('section', { class: `block ${b.type}` },
          h('header', {}, h('b', {}, t.name),
            i > 0 && h('button', { 'aria-label': `${t.name} 위로`, onclick: () => move(i, -1) }, icon('up')),
            i < D.blocks.length - 1 && h('button', { 'aria-label': `${t.name} 아래로`, onclick: () => move(i, 1) }, icon('down')),
            b.type !== 'task' && h('button', { 'aria-label': `${t.name} 빼기`, onclick: () => (D.blocks.splice(i, 1), draw()) }, icon('x'))),
          area,
          b.type === 'refs' && h('div', { class: 'row refs' },
            (b.files || []).map((f, n) => h('span', { class: 'ref' }, f, h('button', { 'aria-label': `${f} 빼기`, onclick: () => (b.files.splice(n, 1), draw()) }, icon('x')))),
            h('button', { class: 'btn small', onclick: () => browse({ start: D.cwd, files: true, onpick: (p) => ((b.files = [...new Set([...(b.files || []), relTo(D.cwd, p)])]), draw()) }) }, '파일 고르기')));
      }),
    );
    const rest = Object.keys(BLOCKS).filter((k) => !D.blocks.some((b) => b.type === k));
    $add.replaceChildren(...rest.map((k) => h('button', { class: 'chip', onclick: () => (D.blocks.push({ type: k, text: '' }), draw(D.blocks.length - 1)) }, `+ ${BLOCKS[k].name}`)));
    $add.hidden = !rest.length;
    refresh();
    if (focus !== undefined) $blocks.children[focus].querySelector('textarea').focus();
  }
  const useBlocks = (blocks) => {
    if (compose(D.blocks) && !confirm('지금 적은 내용을 지우고 이 양식으로 바꿀까요?')) return;
    D.blocks = structuredClone(blocks).filter((b) => BLOCKS[b.type]);
    draw(0);
  };
  const drawStarters = () =>
    $starters.replaceChildren(
      ...S.templates.map((t) => h('button', { class: 'chip on', onclick: () => useBlocks(t.blocks) }, t.name)),
      ...STARTERS.map((t) => h('button', { class: 'chip', onclick: () => useBlocks(t.blocks) }, t.name)));
  const $modes = h('div', { class: 'seg' });
  const drawModes = () => {
    $modes.replaceChildren(...MODES.map(([id, name]) => h('button', { 'aria-pressed': String(D.mode === id), onclick: () => ((D.mode = id), save(), drawModes()) }, name)));
    $modeHint.textContent = MODES.find((m) => m[0] === D.mode)[2];
  };
  const select = (id, label, opts, key) => {
    const s = h('select', { id, onchange: (e) => ((D[key] = e.target.value), save()) }, opts.map(([v, t]) => h('option', { value: v }, t)));
    s.value = D[key];
    return h('label', { class: 'field', for: id }, label, s);
  };
  const $max = h('input', { type: 'number', id: 'max', min: '0.05', step: '0.5', inputmode: 'decimal', oninput: (e) => ((D.maxUsd = Number(e.target.value)), save()) });
  $max.value = D.maxUsd;

  main.replaceChildren(
    h('div', { class: 'page' },
      h('div', { class: 'bar' }, backBtn(), h('h1', {}, '무엇을 시킬까요?')),
      $starters, $blocks, $add,
      h('div', { class: 'row' },
        h('button', { class: 'btn small line', 'aria-expanded': 'false', onclick: (e) => (($preview.hidden = !$preview.hidden), e.currentTarget.setAttribute('aria-expanded', String(!$preview.hidden))) }, '실제로 보낼 글 보기'),
        h('button', { class: 'btn small line', onclick: act(async () => {
          const name = prompt('양식 이름을 정하세요');
          if (!name?.trim()) return;
          S.templates = (await post('/api/templates', { name, blocks: D.blocks.map(({ type, text }) => ({ type, text })) })).templates;
          drawStarters();
          toast('내 양식으로 저장했습니다.');
        }) }, '내 양식으로 저장')),
      $preview,
      h('button', { class: 'pick', onclick: () => browse({ start: D.cwd, onpick: (p) => ((D.cwd = p), save(), drawFolder()) }) }, icon('folder'), $folder, icon('next')),
      h('div', { class: 'stack' }, $modes, $modeHint),
      h('div', { class: 'fields' },
        select('model', '모델', S.models.map((m) => [m.id, `${m.name} · ${m.hint}`]), 'model'),
        select('effort', '생각하는 정도', Object.entries(EFFORT), 'effort'),
        h('label', { class: 'field', for: 'max' }, '이 작업에 쓸 최대 금액 ($)', $max)),
      h('div', { class: 'launch' },
        h('button', { class: 'btn main-act wide', onclick: act(async () => {
          const text = compose(D.blocks);
          if (!D.blocks.some((b) => b.type === 'task' && b.text.trim())) throw new Error('"할 일"을 적어주세요.');
          if (!D.cwd) throw new Error('작업할 폴더를 고르세요.');
          const title = D.blocks.find((b) => b.type === 'task').text.trim().split('\n').filter((l) => l.trim()).at(-1).slice(0, 60);
          const { id } = await post('/api/jobs', { prompt: text, title, cwd: D.cwd, model: D.model, effort: D.effort, mode: D.mode, maxUsd: D.maxUsd });
          D.blocks = [{ type: 'task', text: '' }];
          save();
          go(`job/${id}`);
        }) }, '실행'))));
  drawStarters();
  drawFolder();
  drawModes();
  draw();
}

/* ---------- 폴더와 파일 ---------- */
function modal(...kids) {
  const d = h('dialog', { onclose: () => d.remove(), onclick: (e) => e.target === d && d.close() }, h('div', { class: 'in' }, kids));
  document.body.append(d);
  d.showModal();
  return d;
}
function browse({ start, files = false, onpick }) {
  const $path = h('p', { class: 'muted' });
  const $list = h('ul', { class: 'fs' });
  let here = '';
  const open = async (p) => {
    if (!p) {
      here = '';
      $path.textContent = '허용한 폴더';
      return $list.replaceChildren(...S.roots.map((r) => item(r.name, 'folder', () => open(r.path))));
    }
    const r = await get(`/api/fs?path=${encodeURIComponent(p)}`);
    here = r.path;
    $path.textContent = r.path;
    $list.replaceChildren(
      item('위로', 'up', () => open(r.up)),
      ...r.items.filter((x) => x.dir || files).map((x) => item(x.name, x.dir ? 'folder' : 'file', () => (x.dir ? open(x.path) : (onpick(x.path), d.close())))),
      r.more ? h('li', { class: 'muted' }, `${r.more}개는 생략했습니다`) : '');
  };
  const item = (name, ic, fn) => h('li', {}, h('button', { onclick: act(fn) }, icon(ic), h('span', {}, name)));
  const d = modal(
    h('h2', {}, files ? '참고할 파일' : '작업할 폴더'), $path, $list,
    h('div', { class: 'row' },
      !files && h('button', { class: 'btn main-act', onclick: act(() => {
        if (!here) throw new Error('폴더를 하나 열어주세요.');
        onpick(here);
        d.close();
      }) }, '이 폴더에서 작업'),
      !files && h('button', { class: 'btn', onclick: act(async () => {
        if (!here) throw new Error('새 폴더를 만들 위치를 먼저 여세요.');
        const name = prompt('새 폴더 이름');
        if (name) await open((await post('/api/fs/mkdir', { path: here, name })).path);
      }) }, '새 폴더'),
      h('button', { class: 'btn', onclick: () => d.close() }, '닫기')));
  open(start).catch(() => open(''));
}
const IMG = /\.(png|jpe?g|gif|webp|svg)$/i;
async function openFile(jobId, p) {
  if (/\.html?$/i.test(p) || IMG.test(p)) {
    const { url } = await post('/api/preview', { id: jobId, path: p });
    const d = modal(h('h2', {}, base(p)), h('iframe', { class: 'frame', src: url, sandbox: 'allow-scripts allow-pointer-lock allow-modals', title: base(p) }),
      h('div', { class: 'row' }, h('a', { class: 'btn', href: url, target: '_blank', rel: 'noopener' }, '새 창에서 열기'), h('button', { class: 'btn', onclick: () => d.close() }, '닫기')));
    return;
  }
  const f = await get(`/api/file?path=${encodeURIComponent(p)}`);
  const d = modal(h('h2', {}, base(p)), f.binary ? h('p', {}, '글로 볼 수 없는 파일입니다. PC에서 여세요.') : /\.md$/i.test(p) ? markdown(f.text) : h('pre', {}, f.text), h('button', { class: 'btn', onclick: () => d.close() }, '닫기'));
}

/* ---------- 작업 상세 ---------- */
function bodyView(b) {
  if (!b) return null;
  if (b.type === 'diff') return h('div', { class: 'stack' }, b.del && h('pre', { class: 'del', 'aria-label': '지우는 내용' }, b.del), b.add && h('pre', { class: 'add', 'aria-label': '넣는 내용' }, b.add));
  if (b.type === 'plan') return markdown(b.text);
  return b.text && b.text !== '{}' ? h('pre', {}, b.text) : null;
}
function detail(main, id) {
  let J = S.jobs.find((j) => j.id === id);
  if (!J) return main.replaceChildren(h('div', { class: 'page' }, h('div', { class: 'bar' }, backBtn(), h('h1', {}, '없는 작업입니다'))));
  let last = 0;
  let live = null;
  let liveText = '';
  const tools = new Map();
  const shown = new Set();
  const $now = h('div', { class: 'now' });
  const $meta = h('div', { class: 'd-meta' });
  const $todos = h('details', { class: 'todos' });
  const $asks = h('div', { class: 'stack' });
  const $feed = h('div', { class: 'stack' });
  const $input = h('textarea', { rows: 1, id: 'talk', 'aria-label': '이어서 지시' });
  const $stop = h('button', { class: 'btn', onclick: act(() => post('/api/job/stop', { id })) }, '멈춤');
  const $remove = h('button', { class: 'icon-btn', 'aria-label': '작업 기록 지우기', onclick: act(async () => confirm('이 작업의 기록을 지울까요? 만든 파일은 그대로 남습니다.') && (await post('/api/job/remove', { id }))) }, icon('trash'));
  const send = act(async () => {
    const text = $input.value.trim();
    if (!text) return;
    await post('/api/job/message', { id, text });
    $input.value = '';
  });
  const $head = h('div', { class: 'd-head' }, h('div', { class: 'd-title' }, backBtn(), h('h1', {}, J.title), $remove), $now, $todos, $meta);
  main.replaceChildren(
    h('div', { class: 'detail' },
      $head,
      h('div', { class: 'feed' }, $feed, $asks),
      h('div', { class: 'talk' }, $input, $stop, h('button', { class: 'btn main-act', onclick: send }, '보내기'))));

  const atEnd = () => main.scrollHeight - main.scrollTop - main.clientHeight < 160;
  const keep = (fn) => {
    const stick = atEnd();
    fn();
    if (stick) main.scrollTop = main.scrollHeight;
  };
  const clearLive = () => {
    live?.remove();
    live = null;
    liveText = '';
  };
  const render = (e) => {
    if (e.kind === 'user') return h('div', { class: 'me' }, e.text);
    if (e.kind === 'text') return markdown(e.text);
    if (e.kind === 'notice') return h('p', { class: `note ${e.level}` }, e.text);
    if (e.kind === 'tool') {
      const $dot = h('span', { class: 'dot running' });
      const $body = h('div', { class: 'stack' }, bodyView(e.body));
      tools.set(e.id, { $dot, $body });
      return h('details', { class: `tool ${e.sub ? 'sub' : ''}` }, h('summary', {}, $dot, h('b', {}, e.label), h('code', {}, e.detail || '')), $body);
    }
    if (e.kind === 'tool_end') {
      const t = tools.get(e.id);
      if (t) {
        t.$dot.className = `dot ${e.ok ? 'done' : 'error'}`;
        if (e.output) t.$body.append(h('pre', {}, e.output));
      }
      return null;
    }
    if (e.kind === 'ask_done') {
      if (e.askKind === 'question' && e.answers) return h('div', { class: 'me' }, Object.values(e.answers).join('\n'));
      const word = { allow: '허용함', always: '계속 허용함', deny: '거절함' }[e.decision];
      return h('p', { class: 'note' }, `${word}: ${[e.label, e.detail].filter(Boolean).join(' · ')}${e.decision === 'deny' && e.message ? ` (${e.message})` : ''}`);
    }
    if (e.kind === 'done') {
      for (const t of tools.values()) if (t.$dot.classList.contains('running')) t.$dot.className = 'dot';
      return h('div', { class: 'end' }, h('b', {}, STATUS[e.status]),
        e.error && h('span', {}, e.error),
        e.status === 'budget' && h('span', {}, `이번 실행에 정한 ${usd(e.maxUsd)}를 다 써서 멈췄습니다. 이어서 지시하면 다시 같은 한도로 계속합니다.`),
        h('span', {}, `${span(e.ms)} · ${usd(e.usd)}`));
    }
    return null;
  };
  const $files = h('div', { class: 'files' });
  const V = {
    id,
    event(e) {
      if (e.seq <= last) return;
      last = e.seq;
      keep(() => {
        if (e.kind === 'text' || e.kind === 'done') clearLive();
        const el = render(e);
        if (el) $feed.append(el);
      });
    },
    delta(t) {
      keep(() => {
        liveText += t;
        const next = markdown(liveText);
        if (live) live.replaceWith(next);
        else $feed.append(next);
        live = next;
      });
    },
    job(j) {
      J = j;
      const active = j.status === 'running' || j.status === 'waiting';
      $now.replaceChildren(h('span', { class: `dot ${j.status}` }), h('span', {}, j.status === 'running' ? j.step || STATUS.running : STATUS[j.status]));
      $stop.hidden = !(active || j.status === 'queued');
      $remove.hidden = active;
      $input.placeholder = active ? '추가로 지시하기' : '이어서 지시하기';
      V.tick();
      const done = j.todos.filter((t) => t.status === 'completed').length;
      $todos.hidden = !j.todos.length;
      $todos.replaceChildren(
        h('summary', {}, h('span', { class: 'steps' }, j.todos.map((t) => h('i', { class: t.status }))), `${j.todos.length}단계 중 ${done}단계 끝남`),
        h('ol', {}, j.todos.map((t) => h('li', { class: t.status }, h('span', { class: `dot ${{ completed: 'done', in_progress: 'running' }[t.status] || 'queued'}` }), t.text))));
      const ids = j.asks.map((a) => a.id);
      keep(() => {
        for (const c of [...$asks.children]) if (!ids.includes(c.dataset.id)) c.remove();
        for (const a of j.asks) if (![...$asks.children].some((c) => c.dataset.id === a.id)) $asks.append(askCard(id, a));
        $files.replaceChildren(...(j.files.length && !active ? j.files.map((f) => h('button', { class: 'chip', onclick: act(() => openFile(id, f)) }, relTo(j.cwd, f))) : []));
        if (!$files.isConnected) $asks.before($files);
      });
      // 새 확인 요청은 무엇을 허용하는지(제목과 파일 이름)부터 보이게 맨 위를 맞춘다
      const fresh = j.asks.find((a) => !shown.has(a.id));
      j.asks.forEach((a) => shown.add(a.id));
      if (fresh) {
        const card = [...$asks.children].find((c) => c.dataset.id === fresh.id);
        main.scrollTop += card.getBoundingClientRect().top - $head.getBoundingClientRect().bottom - 12;
      }
    },
    tick() {
      const t = J.startedAt ? span((J.endedAt || Date.now()) - J.startedAt) : '';
      $meta.replaceChildren(h('span', {}, h('b', {}, usd(J.usd + J.liveUsd)), J.liveUsd ? ' 쓰는 중 (예상)' : ' 사용'), t && h('span', {}, t), h('span', {}, S.models.find((m) => m.id === J.model)?.name || J.model), h('span', {}, base(J.cwd)));
    },
    async sync() {
      const r = await get(`/api/job?id=${encodeURIComponent(id)}&after=${last}`);
      if (view !== V) return;
      r.events.forEach(V.event);
      V.job(r.job);
    },
  };
  view = V;
  V.job(J);
  V.sync().then(() => {
    main.scrollTop = main.scrollHeight;
    shown.clear();
    V.job(J);
  }).catch((e) => toast(e.message));
}
setInterval(() => view?.tick(), 1000);

function askCard(jobId, a) {
  const answer = (body) => act(() => post('/api/job/answer', { id: jobId, askId: a.id, ...body() }));
  const deny = (label, ask) =>
    h('button', { class: 'btn', onclick: act(async () => {
      const message = prompt(ask, '');
      if (message === null) return;
      await post('/api/job/answer', { id: jobId, askId: a.id, decision: 'deny', message: message.trim() || undefined });
    }) }, label);
  const card = h('section', { class: 'ask', role: 'alert' });
  card.dataset.id = a.id;
  if (a.kind === 'question') {
    const picks = (a.questions || []).map(() => new Set());
    const typed = [];
    card.append(h('h2', {}, 'Claude가 물어봅니다'));
    a.questions.forEach((q, i) => {
      const $o = h('div', { class: 'opts' });
      const draw = () =>
        $o.replaceChildren(...q.options.map((o) => h('button', { 'aria-pressed': String(picks[i].has(o.label)), onclick: () => {
          if (picks[i].has(o.label)) picks[i].delete(o.label);
          else {
            if (!q.multiSelect) picks[i].clear();
            picks[i].add(o.label);
          }
          draw();
        } }, o.label, o.description && h('small', {}, o.description))));
      draw();
      card.append(h('strong', {}, q.question), $o, h('input', { type: 'text', 'aria-label': '직접 답하기', placeholder: '직접 답하기', oninput: (e) => (typed[i] = e.target.value) }));
    });
    card.append(h('button', { class: 'btn call wide', onclick: act(async () => {
      const answers = {};
      a.questions.forEach((q, i) => (answers[q.question] = [...picks[i], typed[i]?.trim()].filter(Boolean).join(', ')));
      if (Object.values(answers).some((v) => !v)) throw new Error('모든 질문에 답해주세요.');
      await post('/api/job/answer', { id: jobId, askId: a.id, decision: 'allow', answers });
    }) }, '답 보내기'));
  } else if (a.kind === 'plan') {
    card.append(h('h2', {}, '이 계획대로 진행할까요?'), bodyView(a.body), h('div', { class: 'acts' },
      deny('고칠 점 말하기', '계획에서 무엇을 바꿀까요?'), h('button', { class: 'btn call', onclick: answer(() => ({ decision: 'allow' })) }, '진행')));
  } else {
    card.append(...[h('h2', {}, `${a.label}, 허용할까요?`), a.detail && a.body.type === 'diff' && h('p', {}, a.detail), a.reason && h('p', { class: 'muted' }, a.reason), bodyView(a.body)].filter(Boolean),
      h('div', { class: 'acts' }, deny('거절', '거절하는 이유나 대신 할 일이 있으면 적어주세요 (비워도 됩니다)'), h('button', { class: 'btn call', onclick: answer(() => ({ decision: 'allow' })) }, '허용'),
        a.always && h('button', { class: 'btn full', onclick: answer(() => ({ decision: 'always' })) }, `이 작업에서 계속 허용: ${a.always}`)));
  }
  return card;
}

/* ---------- 설정 ---------- */
function settings(main) {
  const v = { ...S.settings };
  const field = (id, label, attrs) => {
    const i = h('input', { type: 'number', id, inputmode: 'decimal', ...attrs, oninput: (e) => (v[id] = Number(e.target.value)) });
    i.value = v[id];
    return h('label', { class: 'field', for: id }, label, i);
  };
  const $dev = h('div', { class: 'list' });
  const drawDev = async () => {
    const { devices } = await get('/api/devices');
    $dev.replaceChildren(...devices.map((d) => h('div', {}, h('span', {}, d.name, d.me && ' (지금 이 기기)', h('div', { class: 'muted' }, `마지막 사용 ${new Date(d.seenAt).toLocaleString('ko-KR')}`)),
      h('button', { class: 'btn small line', onclick: act(async () => {
        if (!confirm(`${d.name}의 연결을 끊을까요?`)) return;
        await post('/api/devices/remove', { id: d.id });
        if (d.me) gate();
        else await drawDev();
      }) }, '연결 끊기'))));
  };
  const $tpl = h('div', { class: 'list' });
  const drawTpl = () => $tpl.replaceChildren(...S.templates.map((t) => h('div', {}, h('span', {}, t.name), h('button', { class: 'btn small line', onclick: act(async () => ((S.templates = (await post('/api/templates/remove', { name: t.name })).templates), drawTpl())) }, '지우기'))));
  main.replaceChildren(h('div', { class: 'page' },
    h('div', { class: 'bar' }, backBtn(), h('h1', {}, '설정')),
    h('section', { class: 'stack' }, h('h2', {}, '크레딧'),
      h('div', { class: 'fields' },
        field('creditUsd', '월 크레딧 ($)', { min: '1' }), field('monthlyCapUsd', '이 프로그램이 쓸 한도 ($)', { min: '0' }),
        field('billingDay', '크레딧이 들어오는 날 (매월)', { min: '1', max: '31' }), field('parallel', '동시에 할 작업 수', { min: '1', max: '6' })),
      h('p', { class: 'muted' }, '여기 금액은 이 프로그램이 계산한 예상치입니다. 실제 잔액은 ', h('a', { href: 'https://platform.claude.com/spending/billing', target: '_blank', rel: 'noopener' }, 'Claude 콘솔 Billing'), '에서 확인하세요. 한도에 닿으면 새 작업을 시작하지 않습니다.'),
      h('div', {}, h('button', { class: 'btn main-act', onclick: act(async () => (await post('/api/settings', v), toast('저장했습니다.'))) }, '저장'))),
    h('section', { class: 'stack' }, h('h2', {}, '연결된 기기'), $dev, h('div', {}, h('button', { class: 'btn', onclick: act(invite) }, '휴대폰 연결하기'))),
    S.templates.length ? h('section', { class: 'stack' }, h('h2', {}, '내 양식'), $tpl) : ''));
  drawDev().catch((e) => toast(e.message));
  drawTpl();
}
async function invite() {
  const { links } = await post('/api/devices/invite');
  if (!links.length) throw new Error('PC가 네트워크에 연결돼 있지 않습니다.');
  const $qr = h('div', { class: 'qr' });
  const $url = h('p', { class: 'muted' });
  const $tabs = h('div', { class: 'row' });
  const show = (n) => {
    // 서버가 직접 만든 QR 그림이라 외부 내용이 섞이지 않는다
    $qr.replaceChildren(document.importNode(new DOMParser().parseFromString(links[n].qr, 'image/svg+xml').documentElement, true));
    $url.textContent = links[n].url;
    $tabs.replaceChildren(...links.map((l, i) => h('button', { class: `chip ${i === n ? 'on' : ''}`, onclick: () => show(i) }, l.label)));
  };
  show(0);
  const d = modal(h('h2', {}, '휴대폰 카메라로 비추세요'), $tabs, $qr, $url, h('p', { class: 'muted' }, '10분 동안 한 번만 쓸 수 있습니다. 이 QR로 연결한 사람은 PC에서 작업을 실행할 수 있으니 남에게 보여주지 마세요.'), h('button', { class: 'btn', onclick: () => d.close() }, '닫기'));
}

/* ---------- 시작 ---------- */
function gate(msg) {
  S = null;
  view = null;
  ws?.close();
  $app.replaceChildren(h('div', { class: 'gate' }, h('h1', {}, '연결이 필요합니다'), h('p', {}, msg || 'PC 터미널에 나온 QR 코드를 휴대폰 카메라로 비추면 연결됩니다. QR이 보이지 않으면 터미널에서 p를 누르세요.')));
}
const deviceName = () => {
  const u = navigator.userAgent;
  const os = /iPhone/.test(u) ? '아이폰' : /iPad/.test(u) ? '아이패드' : /Android/.test(u) ? '안드로이드' : /Mac/.test(u) ? 'Mac' : /Windows/.test(u) ? 'Windows PC' : 'PC';
  return `${os} · ${/SamsungBrowser/.test(u) ? '삼성 인터넷' : /Edg/.test(u) ? 'Edge' : /CriOS|Chrome/.test(u) ? 'Chrome' : /Safari/.test(u) ? 'Safari' : '브라우저'}`;
};
async function start() {
  const code = location.hash.match(/^#pair=([\w-]+)$/)?.[1];
  if (code) {
    history.replaceState(null, '', '/#/');
    try {
      await post('/api/pair', { code, name: deviceName() });
    } catch (e) {
      // 이미 등록된 기기에서 옛 QR을 다시 열었으면 그냥 이어서 쓴다
      if (!(await fetch('/api/state').then((r) => r.ok, () => false))) return gate(e.message);
    }
  }
  try {
    S = await get('/api/state');
  } catch (e) {
    if (e.status !== 401) gate(`${e.message} PC에서 프로그램이 켜져 있는지 확인한 뒤 새로고침하세요.`);
    return;
  }
  layout();
  connect();
}
addEventListener('hashchange', () => location.hash.startsWith('#pair=') && start());
start();
