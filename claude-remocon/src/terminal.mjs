// 터미널 화면. 휴대폰에서 시킨 작업이 이 PC에서 어떻게 실행되는지 그대로 흘려보낸다.
import QRCode from 'qrcode';

const on = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (n) => (s) => (on ? `\x1b[${n}m${s}\x1b[0m` : s);
export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const blue = paint(34);
// 모델 출력이나 파일 이름에 섞인 제어 문자가 터미널을 조작하지 못하게 한다.
const clean = (s) => String(s ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');

const END = { done: green('완료'), error: red('오류'), stopped: yellow('멈춤'), budget: yellow('작업 한도 도달') };

export function attachTerminal(jobs) {
  const log = (job, s) => console.log(`${dim(new Date().toTimeString().slice(0, 8))} ${blue(`[${clean(job.title).slice(0, 16)}]`)} ${s}`);
  jobs.on('event', ({ event: e, job }) => {
    if (e.kind === 'user') log(job, `${bold('지시')} ${clean(e.text).split('\n').slice(0, 3).join(' / ').slice(0, 200)}`);
    else if (e.kind === 'text') log(job, clean(e.text));
    else if (e.kind === 'tool') log(job, `${bold(`› ${clean(e.label)}`)} ${clean(e.detail).replaceAll('\n', ' ')}`);
    else if (e.kind === 'tool_end' && !e.ok) log(job, red(`  실패: ${clean(e.output).split('\n')[0]}`));
    else if (e.kind === 'todos') log(job, dim(`할 일 ${e.items.filter((t) => t.status === 'completed').length}/${e.items.length}`));
    else if (e.kind === 'notice') log(job, yellow(clean(e.text)));
    else if (e.kind === 'ask_done') log(job, `${e.decision === 'deny' ? red('거절') : green('허용')} ${clean(e.label)}`);
    else if (e.kind === 'done') log(job, `${END[e.status]} ${e.error ? clean(e.error) : ''} ${dim(`$${e.usd.toFixed(3)}, ${Math.round(e.ms / 1000)}초`)}`);
  });
  jobs.on('ask', ({ job, ask }) => log(job, yellow(`휴대폰 확인을 기다리는 중: ${clean(ask.label)} ${clean(ask.detail)}`)));
}

export async function printInvite(auth, addrs) {
  if (!addrs.length) return console.log(yellow('네트워크에 연결돼 있지 않아 휴대폰 주소를 만들 수 없습니다.'));
  const link = `${addrs[0].url}/#pair=${auth.invite()}`;
  console.log(await QRCode.toString(link, { type: 'terminal', small: true }));
  console.log(`휴대폰 카메라로 비추세요 (${addrs[0].label}, 10분 동안 한 번만 사용)`);
  console.log(dim(link));
  console.log();
}

/** 화면에 글자가 보이지 않는 입력. */
export function askSecret(label) {
  return new Promise((resolve, reject) => {
    const { stdin, stdout } = process;
    if (!stdin.isTTY) return reject(new Error('API 키를 입력하려면 터미널에서 직접 실행하세요.'));
    stdout.write(label);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    let buf = '';
    const end = (fn) => {
      stdin.off('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write('\n');
      fn();
    };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return end(() => resolve(buf.trim()));
        if (c === '\x03') return end(() => reject(new Error('취소했습니다.')));
        if (c === '\x7f' || c === '\b') {
          if (buf) stdout.write('\b \b');
          buf = buf.slice(0, -1);
        } else if (c >= ' ') {
          buf += c;
          stdout.write('*');
        }
      }
    };
    stdin.on('data', onData);
  });
}
