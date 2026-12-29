// 체험 모드. API를 부르지 않고 미리 짠 각본으로 화면 흐름을 보여준다.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describeTool, toolBody } from './describe.mjs';

const PAGE = `<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>오늘의 메뉴</title>
<body style="font:20px sans-serif;margin:0;display:grid;place-content:center;min-height:100vh;background:#ffd84d;text-align:center"><h1>오늘은 김치찌개</h1><button onclick="this.textContent='맛있게 드세요!'" style="font:inherit;padding:14px 24px">주문하기</button></body></html>`;

export class DemoEngine {
  start(job, run, cb) {
    const ctl = { stopped: false, inbox: [] };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms * Number(process.env.REMOCON_DEMO_SPEED || 1)));
    let cost = 0;
    const spend = (n) => cb.cost((cost += n));
    const say = async (text) => {
      for (const w of text.match(/\S+\s*/g)) {
        if (ctl.stopped) return;
        cb.delta(w);
        await wait(40);
      }
      cb.event({ kind: 'text', text });
      spend(0.012);
    };
    const tool = async (name, input, output, ms = 900) => {
      if (ctl.stopped) return;
      const id = randomUUID();
      cb.event({ kind: 'tool', id, name, ...describeTool(name, input, job.cwd), body: toolBody(name, input) });
      await wait(ms);
      cb.event({ kind: 'tool_end', id, ok: true, output });
      spend(0.02);
    };
    const ask = (name, input, extra = {}) => ctl.stopped ? { decision: 'deny' } : cb.ask({ id: randomUUID(), kind: 'tool', tool: name, ...describeTool(name, input, job.cwd), reason: '', body: toolBody(name, input, Infinity), always: '', ...extra });
    const steps = ['폴더 살펴보기', '페이지 만들기', '실행해서 확인하기'];
    const todo = (n) => !ctl.stopped && cb.event({ kind: 'todos', items: steps.map((text, i) => ({ text, status: i < n ? 'completed' : i === n ? 'in_progress' : 'pending' })) });
    const file = path.join(job.cwd, 'demo-menu.html');

    const script = async () => {
      cb.session(randomUUID());
      await wait(500);
      await say('폴더를 먼저 살펴본 뒤 페이지를 만들겠습니다.');
      todo(0);
      await tool('Glob', { pattern: '**/*' }, 'README.md');
      todo(1);
      const q = { questions: [{ question: '페이지 배경색은 어떤 게 좋을까요?', header: '배경색', multiSelect: false, options: [{ label: '노란색', description: '밝고 눈에 띕니다' }, { label: '흰색', description: '깔끔합니다' }] }] };
      await ask('AskUserQuestion', q, { kind: 'question', questions: q.questions });
      const w = { file_path: file, content: PAGE };
      const a = await ask('Write', w, { always: '작업 폴더 안의 파일 수정 전부' });
      if (!ctl.stopped && a.decision !== 'deny') {
        fs.writeFileSync(file, PAGE);
        await tool('Write', w, '파일을 만들었습니다.');
      }
      todo(2);
      const c = { command: 'node --version', description: 'Node 버전 확인' };
      if ((await ask('Bash', c, { always: 'Bash: node --version' })).decision !== 'deny') await tool('Bash', c, process.version);
      if (ctl.stopped) return { status: 'stopped', usd: cost, turns: 3 };
      todo(3);
      for (const t of ctl.inbox) await say(`추가 지시를 확인했습니다: ${t}`);
      await say('## 체험이 끝났습니다\n\n- `demo-menu.html` 파일을 만들었습니다. 아래 버튼을 누르면 휴대폰에서 바로 볼 수 있습니다.\n- 이 기록은 **각본**이며 실제 Claude가 실행한 것이 아닙니다.');
      return { status: 'done', usd: cost, turns: 4 };
    };
    return { done: script(), push: (t) => (ctl.inbox.push(t), true), stop: () => (ctl.stopped = true) };
  }
}
