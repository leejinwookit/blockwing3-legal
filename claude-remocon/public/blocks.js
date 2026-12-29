// 프롬프트 블록과 기본 양식.
export const BLOCKS = {
  task: { name: '할 일', hint: '무엇을 해 주면 되는지 적어주세요' },
  why: { name: '배경', hint: '왜 필요한지, 누가 쓰는지' },
  rules: { name: '지킬 것', hint: '하지 말아야 할 것, 꼭 지켜야 할 것' },
  refs: { name: '참고 파일', hint: '이 파일에서 무엇을 보면 되는지 (안 적어도 됩니다)' },
  output: { name: '결과물', hint: '어떤 형태로 받고 싶은지. 예: index.html 파일 하나' },
  check: { name: '확인 방법', hint: '다 됐다는 걸 어떻게 확인할지. 예: 테스트가 모두 통과' },
};
const b = (type, text = '') => ({ type, text });
export const STARTERS = [
  { name: '웹페이지', blocks: [b('task', '다음 내용으로 웹페이지를 만들어줘.\n\n'), b('output', 'index.html 파일 하나. 휴대폰에서도 잘 보이게.'), b('check', '열었을 때 오류가 없고 글자가 잘리지 않을 것')] },
  { name: '버그 고치기', blocks: [b('task', '이런 문제가 있어. 원인을 찾아서 고쳐줘.\n\n'), b('why', '언제 생기는지: \n원래 기대한 동작: '), b('rules', '관련 없는 코드는 바꾸지 않기'), b('check', '문제가 다시 생기지 않는 것을 직접 실행해서 확인')] },
  { name: '조사 보고서', blocks: [b('task', '다음 주제를 웹에서 조사해줘.\n\n'), b('rules', '출처 링크를 함께 적기. 확인되지 않은 내용은 확인되지 않았다고 쓰기'), b('output', '보고서.md 파일. 맨 위에 세 줄 요약.')] },
  { name: '파일 정리', blocks: [b('task', '이 폴더의 파일을 종류별로 정리해줘.'), b('rules', '파일을 지우지 않기. 옮기기 전에 계획을 먼저 보여주기'), b('output', '무엇을 어디로 옮겼는지 목록')] },
  { name: '코드 설명', blocks: [b('task', '이 폴더의 프로그램이 어떻게 돌아가는지 개발을 모르는 사람도 알 수 있게 설명해줘.'), b('rules', '파일을 바꾸지 않기')] },
];

export function compose(blocks) {
  const used = blocks.filter((x) => x.text.trim() || x.files?.length);
  if (used.length === 1 && used[0].type === 'task') return used[0].text.trim();
  return used
    .map((x) => [`## ${BLOCKS[x.type].name}`, x.text.trim(), ...(x.files || []).map((f) => `- @${f}`)].filter(Boolean).join('\n'))
    .join('\n\n');
}
