# 클로드 리모컨

내 PC에서 Claude에게 일을 시키고, 휴대폰에서 지시하고 지켜보고 승인하는 프로그램입니다.
Claude Ultra·Max·Team 플랜에 들어 있는 **월간 API 크레딧**(Ultra는 월 200달러)으로 실행됩니다.

- **프롬프트는 화면에서**: "할 일, 배경, 지킬 것, 참고 파일, 결과물, 확인 방법" 블록을 쌓아 만듭니다. 내 양식으로 저장할 수 있습니다.
- **실행은 PC의 CLI에서**: Claude Agent SDK가 Claude Code CLI를 띄워 작업하고, 과정이 터미널에 그대로 나옵니다.
- **진행 상황은 휴대폰에서**: 단계, 실행한 명령, 바뀐 내용, 쓴 금액이 실시간으로 보입니다.
- **조종도 휴대폰에서**: 허용과 거절, 질문에 답하기, 중간에 추가 지시, 멈춤, 이어서 지시, 결과 파일 미리보기.

## 1. 크레딧 준비 (한 번만)

1. PC 브라우저에서 claude.ai > 설정 > 결제 > **API 크레딧**에서 콘솔 조직을 연결합니다.
   - 플랜 가입 후 7일이 지나야 보입니다.
   - 연결한 조직은 직접 바꿀 수 없습니다(고객지원에 요청해야 합니다). 앞으로 쓸 조직을 고르세요.
2. **연결한 그 조직**으로 <https://platform.claude.com>에 들어가 API 키를 만듭니다.
3. 콘솔의 Billing 화면 **Promotional credits**에 크레딧이 보이는지 확인합니다.

| 알아둘 점 | |
|---|---|
| 크레딧이 쓰이는 곳 | Claude API, Agent SDK(이 프로그램), Managed Agents, 콘솔 Playground |
| 쓰이지 않는 곳 | 터미널·IDE·데스크톱에서 직접 쓰는 Claude Code, Claude 앱의 추가 사용량 |
| 남은 크레딧 | 결제 주기가 끝나면 사라지고 다음 달로 넘어가지 않습니다 |
| 다 쓰면 | API 요청이 멈춥니다. 단, 콘솔에 **따로 충전한 돈이나 자동 충전이 있으면 그 돈이 쓰입니다** |

출처: [API credits for Max, Ultra, and Team plans](https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers), [도움말](https://support.claude.com/en/articles/17154008-monthly-api-credits-for-max-ultra-and-team-plans)

## 2. 설치와 실행

[Node.js](https://nodejs.org) 20 이상(LTS)이 필요합니다.

- **Windows**: `start.bat` 더블클릭
- **Mac / Linux**: 터미널에서 `./start.sh`

처음 실행하면 필요한 파일을 내려받고(운영체제에 따라 350~700MB) API 키와 작업 폴더를 물어봅니다.
그다음 터미널에 나오는 QR 코드를 휴대폰 카메라로 비추면 연결됩니다.

크레딧 없이 화면만 먼저 써 보려면:

```bash
npm install
npm run demo
```

## 3. 밖에서 접속하기

기본 상태에서는 PC와 휴대폰이 **같은 와이파이**에 있어야 합니다. 밖에서도 쓰려면 둘 중 하나를 고르세요.

- **Tailscale (추천)**: PC와 휴대폰에 [Tailscale](https://tailscale.com)을 깔고 같은 계정으로 로그인합니다. 설정 > 휴대폰 연결하기에 "어디서나 (Tailscale)"가 나타납니다. 내 기기끼리만 통하고 내용이 암호화됩니다.
- **임시 주소**: PC에 [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)를 깔고 `start.bat --tunnel`로 켭니다. 켤 때마다 주소가 바뀌어 QR을 다시 비춰야 합니다. 주소가 인터넷에 공개되며, 등록한 기기만 들어올 수 있습니다.

PC가 켜져 있고 절전 모드가 아니어야 하며, 터미널 창을 닫으면 작업도 멈춥니다.

## 돈이 새지 않게 하는 장치

- **작업마다 최대 금액**(기본 5달러)을 넘으면 멈춥니다. 한 번의 응답 단위로 확인하므로 조금 넘을 수 있습니다.
- **월 한도**(기본 190달러)에 닿으면 새 작업을 시작하지 않습니다. 실행 중인 작업이 쓸 수 있는 금액까지 미리 빼고 계산합니다.
- 저장한 API 키로만 실행합니다. PC에 있는 다른 키나 Claude 로그인은 쓰지 않고, 다른 인증으로 실행되면 바로 중단합니다.
- 화면의 금액은 이 프로그램이 계산한 **예상치**입니다. 실제 잔액은 [콘솔 Billing](https://platform.claude.com/spending/billing)이 기준입니다. 같은 조직의 다른 사용량은 여기에 보이지 않습니다.
- 설정의 "크레딧이 들어오는 날"을 내 플랜 결제일에 맞춰 주세요.

## 보안

연결된 휴대폰은 이 PC에서 명령을 실행할 수 있습니다. 그래서:

- QR 코드는 10분 동안 한 번만 쓸 수 있고, 설정에서 기기별로 연결을 끊을 수 있습니다. 휴대폰을 잃어버리면 바로 끊으세요.
- 휴대폰에서는 허용한 폴더만 고를 수 있습니다. 폴더 추가는 PC에서만 됩니다.
- 이 폴더 제한은 화면에서 고르는 범위입니다. 승인한 명령은 폴더 밖도 건드릴 수 있으니 **내용을 읽고 허용하세요.**
- 와이파이 접속은 암호화되지 않은 http입니다. 카페 같은 공용 와이파이에서는 Tailscale을 쓰세요.
- API 키는 PC의 `~/.claude-remocon/config.json`에만 저장되고 휴대폰 화면에는 나오지 않습니다.
- 본인 전용으로 만들었습니다. 다른 사람과 함께 쓰는 서비스로 운영하지 마세요.

## 명령

```bash
npm start -- --port 7421
```
```bash
npm run doctor
```
```bash
node bin/remocon.mjs folder ~/내프로젝트
```

각각 다른 포트로 켜기, API 키 점검과 재등록, 작업 폴더 추가입니다. 켜져 있는 동안 터미널에서 `p`는 새 QR, `b`는 PC 브라우저로 열기, `q`는 끄기입니다.

## 개발

`npm test`는 가짜 API 서버에 진짜 Agent SDK와 CLI를 붙여 시험하므로 크레딧을 쓰지 않습니다.
`src/engine.mjs`가 SDK 실행, `src/jobs.mjs`가 대기열과 한도, `src/server.mjs`가 웹 서버, `public/`이 화면입니다.
