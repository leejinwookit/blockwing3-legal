// Claude Agent SDK 실행기. SDK가 이 PC에서 Claude Code CLI를 자식 프로세스로 띄워 작업한다.
import path from 'node:path';
import { query } from '@anthropic-ai/claude-agent-sdk';
import { describeTool, explainError, resultText, toolBody } from './describe.mjs';
import { estimateUsd } from './models.mjs';

const APPEND = `사용자는 휴대폰 화면으로 진행 상황을 보고 있다.
- 답변과 진행 설명, 질문은 한국어로 쓴다.
- 작업 폴더에 CLAUDE.md가 있으면 먼저 읽고 따른다.
- 여러 단계가 필요한 일은 할 일 목록 도구로 단계를 만들고, 진행에 맞춰 상태를 갱신한다.
- 끝나면 무엇을 했는지, 어떤 파일을 만들거나 바꿨는지, 확인하지 못한 점이 무엇인지 짧게 정리한다.`;

/**
 * 자식 프로세스 환경.
 * 월간 크레딧은 콘솔에 연결된 API 키로 실행할 때만 차감된다. 플랜 로그인이나 다른 인증 변수가 섞이면
 * 엉뚱한 곳에서 사용량이 나가므로 Claude/Anthropic 관련 변수를 모두 걷어내고, 전용 설정 폴더를 쓴다.
 */
export function childEnv(apiKey, dir, base = process.env) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!/^(ANTHROPIC|CLAUDE)/i.test(k)) env[k] = v;
  env.ANTHROPIC_API_KEY = apiKey;
  env.CLAUDE_CONFIG_DIR = path.join(dir, 'claude-home');
  env.CLAUDE_AGENT_SDK_CLIENT_APP = 'claude-remocon/1.0.0';
  if (base.REMOCON_API_BASE_URL) env.ANTHROPIC_BASE_URL = base.REMOCON_API_BASE_URL; // 테스트용 가짜 API
  return env;
}

/** 사용자가 보내는 메시지를 순서대로 흘려보내는 통로. 닫기 전까지 추가 지시를 받을 수 있다. */
class Inbox {
  items = [];
  closed = false;
  wake = null;
  push(text) {
    if (this.closed) return false;
    this.items.push({ type: 'user', message: { role: 'user', content: text }, parent_tool_use_id: null });
    this.wake?.();
    return true;
  }
  close() {
    this.closed = true;
    this.wake?.();
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      while (this.items.length) yield this.items.shift();
      if (this.closed) return;
      await new Promise((r) => (this.wake = r));
      this.wake = null;
    }
  }
}

export class ClaudeEngine {
  constructor({ config }) {
    this.config = config;
  }

  /**
   * @param job  작업 정보
   * @param run  { prompt, maxUsd }
   * @param cb   { event, delta, cost, session, ask } 콜백
   * @returns {{ done: Promise<{status, usd, turns, error?}>, push, stop }}
   */
  start(job, run, cb) {
    const inbox = new Inbox();
    inbox.push(run.prompt);
    const abort = new AbortController();
    let stopped = false;

    const q = query({
      prompt: inbox,
      options: {
        cwd: job.cwd,
        model: job.model,
        effort: job.effort,
        permissionMode: job.mode,
        allowedTools: job.allowed || [],
        maxBudgetUsd: run.maxUsd,
        ...(job.sessionId ? { resume: job.sessionId } : {}),
        env: childEnv(this.config.data.apiKey, this.config.dir),
        settingSources: [], // 폴더 안의 설정과 훅이 묻지 않고 실행되는 일을 막는다
        systemPrompt: { type: 'preset', preset: 'claude_code', append: APPEND },
        includePartialMessages: true,
        abortController: abort,
        stderr: (s) => process.env.REMOCON_DEBUG && process.stderr.write(s),
        canUseTool: (name, input, opt) => this.#ask(job, name, input, opt, cb),
      },
    });

    const stop = () => {
      stopped = true;
      inbox.close();
      q.interrupt().catch(() => {});
      setTimeout(() => abort.abort(), 5000).unref();
    };

    return { done: this.#consume(q, job, cb, inbox, abort, () => stopped), push: (t) => inbox.push(t), stop };
  }

  async #ask(job, name, input, opt, cb) {
    const { label, detail } = describeTool(name, input, job.cwd);
    const rules = opt.suppressAlwaysAllowRule ? [] : (opt.suggestions || []).filter((s) => s.type === 'addRules' || s.type === 'setMode' || s.type === 'addDirectories');
    const kind = name === 'AskUserQuestion' ? 'question' : name === 'ExitPlanMode' ? 'plan' : 'tool';
    const answer = await cb.ask(
      {
        id: opt.toolUseID,
        kind,
        tool: name,
        label,
        detail,
        reason: opt.decisionReason || opt.blockedPath || '',
        // 승인 화면에서는 내용을 자르지 않는다. 안 보이는 부분을 허락하게 하면 안 된다.
        body: toolBody(name, input, Infinity),
        questions: kind === 'question' ? input.questions : undefined,
        always: kind === 'tool' && rules.length ? rules.map(ruleText).join(', ') : '',
      },
      opt.signal,
    );
    if (answer.decision === 'deny') return { behavior: 'deny', message: answer.message || '사용자가 거절했습니다. 다른 방법을 찾거나 이유를 물어보세요.' };
    if (kind === 'question') return { behavior: 'allow', updatedInput: { ...input, answers: answer.answers || {} } };
    if (kind === 'plan') job.mode = 'default'; // 계획을 승인했으니 이어서 지시할 때도 실행 단계로 본다
    if (answer.decision === 'always') {
      const updates = rules.map((r) => ({ ...r, destination: 'session' }));
      job.allowed ||= [];
      for (const r of updates) {
        if (r.type === 'addRules' && r.behavior === 'allow') job.allowed.push(...r.rules.map((x) => (x.ruleContent ? `${x.toolName}(${x.ruleContent})` : x.toolName)));
        if (r.type === 'setMode' && r.mode === 'acceptEdits') job.mode = r.mode;
      }
      return { behavior: 'allow', updatedInput: input, updatedPermissions: updates };
    }
    return { behavior: 'allow', updatedInput: input };
  }

  async #consume(q, job, cb, inbox, abort, isStopped) {
    const tasks = new Map(); // 할 일 목록
    const taskCalls = new Map(); // tool_use_id -> 만들려던 할 일
    const before = job.sessionUsd || 0; // 이어하기에서는 세션 누적액이 오므로 이전 금액을 뺀다
    let live = 0;
    let msgModel = job.model;
    let msgUsage = null;
    let result = null;
    let lastError = '';

    try {
      for await (const m of q) {
        const sub = m.parent_tool_use_id || undefined;
        if (m.type === 'system' && m.subtype === 'init') {
          if (m.apiKeySource !== 'ANTHROPIC_API_KEY') {
            abort.abort();
            return { status: 'error', usd: 0, error: `API 키가 아닌 다른 인증(${m.apiKeySource})으로 실행되려 해서 중단했습니다. 크레딧 대신 플랜 한도가 쓰이는 것을 막기 위한 장치입니다.` };
          }
          cb.session(m.session_id);
        } else if (m.type === 'system' && m.subtype === 'api_retry') {
          cb.event({ kind: 'notice', level: 'warn', text: `${explainError(m.error)} (자동 재시도 ${m.attempt}/${m.max_retries})` });
        } else if (m.type === 'stream_event') {
          const e = m.event;
          if (e.type === 'message_start') {
            msgModel = e.message.model;
            msgUsage = e.message.usage;
          } else if (e.type === 'message_delta' && msgUsage) {
            live += estimateUsd(msgModel, { ...msgUsage, output_tokens: e.usage?.output_tokens });
            msgUsage = null;
            cb.cost(live);
          } else if (!sub && e.type === 'content_block_delta' && e.delta.type === 'text_delta') cb.delta(e.delta.text);
        } else if (m.type === 'assistant') {
          for (const b of m.message.content) {
            if (b.type === 'text' && b.text.trim()) {
              if (m.error) lastError = b.text;
              else if (!sub) cb.event({ kind: 'text', text: b.text });
            }
            if (b.type === 'tool_use') this.#tool(b, job, sub, cb, tasks, taskCalls);
          }
        } else if (m.type === 'user' && Array.isArray(m.message.content)) {
          for (const b of m.message.content) {
            if (b.type !== 'tool_result') continue;
            if (taskCalls.has(b.tool_use_id)) {
              const id = m.tool_use_result?.task?.id;
              if (id && !b.is_error) {
                tasks.set(id, taskCalls.get(b.tool_use_id));
                cb.event({ kind: 'todos', items: [...tasks.values()] });
              }
              continue;
            }
            cb.event({ kind: 'tool_end', id: b.tool_use_id, ok: !b.is_error, output: resultText(b.content) });
          }
        } else if (m.type === 'result') {
          result = m;
          if (!(m.queued_turn_count > 0)) inbox.close();
        }
      }
    } catch (e) {
      lastError ||= e.message;
    } finally {
      inbox.close();
    }

    const total = result?.total_cost_usd || 0;
    // 결과 메시지 없이 끝났으면 지금까지 센 예상액을 장부에 남긴다.
    const usd = total > before ? total - before : result && !result.is_error ? 0 : live;
    const out = { usd, sessionUsd: Math.max(total, before + usd), turns: result?.num_turns || 0 };
    if (isStopped()) return { ...out, status: 'stopped' };
    if (result?.subtype === 'error_max_budget_usd') return { ...out, status: 'budget' };
    if (result && !result.is_error) return { ...out, status: 'done' };
    return { ...out, status: 'error', error: explainError(lastError || result?.errors?.join('\n') || result?.result) };
  }

  #tool(b, job, sub, cb, tasks, taskCalls) {
    const i = b.input || {};
    if (b.name === 'TodoWrite') return cb.event({ kind: 'todos', items: (i.todos || []).map((t) => ({ text: t.content, status: t.status })) });
    if (b.name === 'TaskCreate') return void taskCalls.set(b.id, { text: i.subject, status: 'pending' });
    if (b.name === 'TaskUpdate') {
      const t = tasks.get(String(i.taskId));
      if (t && i.status === 'deleted') tasks.delete(String(i.taskId));
      else if (t) Object.assign(t, i.status && { status: i.status }, i.subject && { text: i.subject });
      return cb.event({ kind: 'todos', items: [...tasks.values()].map((x) => ({ ...x })) });
    }
    if (['TaskList', 'TaskGet', 'ToolSearch'].includes(b.name)) return;
    cb.event({ kind: 'tool', id: b.id, name: b.name, sub, ...describeTool(b.name, i, job.cwd), body: toolBody(b.name, i) });
  }
}

export function ruleText(r) {
  if (r.type === 'setMode') return r.mode === 'acceptEdits' ? '작업 폴더 안의 파일 수정 전부' : r.mode;
  if (r.type === 'addDirectories') return `폴더 접근: ${r.directories.join(', ')}`;
  return r.rules.map((x) => (x.ruleContent ? `${x.toolName}: ${x.ruleContent}` : `${x.toolName} 전부`)).join(', ');
}
