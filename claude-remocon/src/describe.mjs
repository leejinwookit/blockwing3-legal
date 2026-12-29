// 도구 호출을 사람이 읽을 한국어 한 줄로 바꾼다.
import path from 'node:path';

const clip = (s, n) => {
  s = String(s ?? '');
  return s.length > n ? s.slice(0, n) + '…' : s;
};

export function describeTool(name, input = {}, cwd = '') {
  const rel = (p) => {
    if (!p) return '';
    const r = path.relative(cwd, p);
    return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : p;
  };
  const first = (s) => clip(String(s ?? '').split('\n')[0], 140);
  switch (name) {
    case 'Read':
      return { label: '파일 읽기', detail: rel(input.file_path) };
    case 'Write':
      return { label: '파일 쓰기', detail: rel(input.file_path), file: input.file_path };
    case 'Edit':
      return { label: '파일 수정', detail: rel(input.file_path), file: input.file_path };
    case 'NotebookEdit':
      return { label: '노트북 수정', detail: rel(input.notebook_path), file: input.notebook_path };
    case 'Bash':
    case 'PowerShell':
      return { label: '명령 실행', detail: first(input.command), note: input.description };
    case 'Glob':
      return { label: '파일 찾기', detail: input.pattern };
    case 'Grep':
      return { label: '내용 검색', detail: input.pattern };
    case 'WebSearch':
      return { label: '웹 검색', detail: input.query };
    case 'WebFetch':
      return { label: '웹페이지 읽기', detail: input.url };
    case 'Task':
    case 'Agent':
      return { label: '도우미에게 맡김', detail: input.description };
    case 'AskUserQuestion':
      return { label: '질문', detail: input.questions?.[0]?.question };
    case 'ExitPlanMode':
      return { label: '계획 제출', detail: '' };
    default:
      return { label: name.replace(/^mcp__/, '').replaceAll('__', ' '), detail: first(JSON.stringify(input)) };
  }
}

/** 단계 카드에 펼쳐 보여줄 원본 입력. 너무 길면 잘라 저장하되 잘랐다고 표시한다. */
export function toolBody(name, input = {}, limit = 6000) {
  const cut = (s) => {
    s = String(s ?? '');
    return s.length > limit ? `${s.slice(0, limit)}\n… (${s.length - limit}자 더 있음)` : s;
  };
  if (name === 'Bash' || name === 'PowerShell') return { type: 'code', text: cut(input.command) };
  if (name === 'Write') return { type: 'diff', add: cut(input.content), del: '' };
  if (name === 'Edit') return { type: 'diff', add: cut(input.new_string), del: cut(input.old_string) };
  if (name === 'ExitPlanMode') return { type: 'plan', text: cut(input.plan) };
  return { type: 'code', text: cut(JSON.stringify(input, null, 2)) };
}

export function resultText(content, limit = 4000) {
  let s = '';
  if (typeof content === 'string') s = content;
  else if (Array.isArray(content)) s = content.map((c) => (c.type === 'text' ? c.text : `[${c.type}]`)).join('\n');
  return s.length > limit ? `${s.slice(0, limit)}\n… (${s.length - limit}자 더 있음)` : s;
}

/** SDK와 API가 주는 영어 오류를 무엇을 해야 하는지 알 수 있는 한국어로 바꾼다. */
export function explainError(raw = '') {
  const s = String(raw);
  if (/credit balance is too low|billing_error/i.test(s))
    return '콘솔의 크레딧 잔액이 부족합니다. 다음 결제 주기에 크레딧이 들어오거나, 콘솔 Billing 화면에서 충전해야 다시 실행됩니다.';
  if (/invalid x-api-key|authentication|invalid api key/i.test(s))
    return 'API 키가 맞지 않습니다. PC 터미널에서 "npm run doctor"로 키를 다시 등록하세요.';
  if (/rate.?limit|429/i.test(s)) return 'API 요청 한도에 걸렸습니다. 잠시 뒤 "이어서 지시"로 계속할 수 있습니다.';
  if (/overloaded|529/i.test(s)) return 'Claude 서버가 혼잡합니다. 잠시 뒤 다시 시도하세요.';
  if (/ENOTFOUND|ECONNREFUSED|fetch failed|Connection error/i.test(s)) return 'Claude 서버에 연결하지 못했습니다. PC의 인터넷 연결을 확인하세요.';
  return clip(s, 500) || '알 수 없는 오류로 멈췄습니다.';
}
