// 진짜 SDK와 CLI를 돈 안 들이고 시험하기 위한 가짜 Messages API.
import http from 'node:http';

export async function mockApi(reply) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (!req.url.startsWith('/v1/messages') || req.url.includes('count_tokens')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(req.url.includes('count_tokens') ? { input_tokens: 10 } : { data: [], has_more: false }));
    }
    const call = { key: req.headers['x-api-key'], auth: req.headers.authorization, body };
    calls.push(call);
    const out = await reply(body, call);
    if (out.error) {
      res.writeHead(out.status, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ type: 'error', error: out.error }));
    }
    const usage = { input_tokens: 1000, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const id = `msg_${calls.length}_${Date.now()}`;
    const stop = out.content.some((c) => c.type === 'tool_use') ? 'tool_use' : 'end_turn';
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ id, type: 'message', role: 'assistant', model: body.model, content: out.content, stop_reason: stop, stop_sequence: null, usage: { ...usage, output_tokens: 1000 } }));
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (e) => res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
    send({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage } });
    out.content.forEach((c, index) => {
      if (c.type === 'text') {
        send({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        send({ type: 'content_block_delta', index, delta: { type: 'text_delta', text: c.text } });
      } else {
        send({ type: 'content_block_start', index, content_block: { type: 'tool_use', id: c.id, name: c.name, input: {} } });
        send({ type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(c.input) } });
      }
      send({ type: 'content_block_stop', index });
    });
    send({ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1000 } });
    send({ type: 'message_stop' });
    res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, calls, close: () => { server.closeAllConnections(); server.close(); } };
}

/** 대화의 본 흐름인지(도구가 붙은 요청) 구분한다. 제목 짓기 같은 보조 호출은 도구가 없다. */
export const isMain = (b) => b.tools?.some((t) => t.name === 'Bash' || t.name === 'Write');
export const text = (t) => ({ type: 'text', text: t });
let n = 0;
export const tool = (name, input) => ({ type: 'tool_use', id: `toolu_${++n}${Date.now()}`, name, input });
