// 모델 목록과 100만 토큰당 달러 단가. 단가는 "진행 중 예상액"에만 쓰고, 끝나면 SDK가 알려준 값으로 바꾼다.
export const MODELS = [
  { id: 'claude-opus-5-6', name: 'Opus 5.6', hint: '기본. 코딩과 복잡한 일', in: 4, out: 20, read: 0.2 },
  { id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', hint: 'Opus의 절반 가격', in: 2, out: 10, read: 0.1 },
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', hint: '가장 저렴. 간단한 정리', in: 0.1, out: 0.5, read: 0.01 },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', hint: '가장 강력하고 가장 비쌈', in: 8, out: 40, read: 0.2 },
];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
export const MODES = ['default', 'acceptEdits', 'plan'];

export function estimateUsd(model, u = {}) {
  const p = MODELS.find((m) => model?.startsWith(m.id)) || MODELS[0];
  return (
    ((u.input_tokens || 0) * p.in +
      (u.cache_creation_input_tokens || 0) * p.in * 1.25 +
      (u.cache_read_input_tokens || 0) * p.read +
      (u.output_tokens || 0) * p.out) /
    1e6
  );
}
