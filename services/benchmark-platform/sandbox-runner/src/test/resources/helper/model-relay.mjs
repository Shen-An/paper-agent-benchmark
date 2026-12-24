// Test-only controlled model relay (runs in pa-r03-model-gateway-test attached to the platform
// test net and to pa-r03-test-sandbox-net with alias `model-relay`). It enforces the frozen model
// and temperature on every upstream request, rejects invalid tokens (401) and model tampering (422),
// and synthesises OpenAI-compatible SSE (or JSON) responses with X-Paper-Agent-* attribution headers.
import http from 'node:http';

const PORT = Number(process.env.RELAY_PORT || 8317);
const EXPECTED_TOKEN = process.env.RELAY_EXPECTED_TOKEN || 'missing-expected-token';
const UPSTREAM = process.env.RELAY_UPSTREAM_URL || 'http://pa-r03-model-stub-test:18099/v1';
const FROZEN_MODEL = process.env.RELAY_FROZEN_MODEL || 'frozen-model';
const FROZEN_TEMPERATURE = Number(process.env.RELAY_TEMPERATURE || 0);
let seq = 0;
const initialStats = () => ({
  authorized: 0, blockedAuth: 0, blockedModel: 0, upstreamTotal: 0,
  upstreamModels: [], upstreamTemperatures: [], upstreamRequests: [],
});
let stats = initialStats();

function json(res, status, obj, extraHeaders = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json', ...extraHeaders });
  res.end(JSON.stringify(obj));
}

function attributionHeaders() {
  return {
    'X-Paper-Agent-Model-Deployment-Id': 'md-r03-frozen',
    'X-Paper-Agent-Model-Mode': 'LOCAL_ENDPOINT',
    'X-Paper-Agent-Model-Provider': 'local-openai',
    'X-Paper-Agent-Model-Id': FROZEN_MODEL,
    'X-Paper-Agent-Revision-Status': 'PINNED',
  };
}

function authorized(req) {
  return req.headers.authorization === `Bearer ${EXPECTED_TOKEN}`;
}

const server = http.createServer((req, res) => {
  if (req.method === 'GET' && req.url.endsWith('/__test/stats')) {
    json(res, 200, stats);
    return;
  }
  if (req.method === 'POST' && req.url.endsWith('/__test/reset')) {
    stats = initialStats();
    json(res, 200, { ok: true });
    return;
  }
  if (req.method === 'GET' && req.url.endsWith('/models')) {
    if (!authorized(req)) {
      stats.blockedAuth++;
      json(res, 401, { error: { message: 'invalid channel token', type: 'auth_error', code: 'INVALID_CHANNEL_TOKEN' } });
      return;
    }
    stats.authorized++;
    json(res, 200, { object: 'list', data: [{ id: FROZEN_MODEL, object: 'model' }] }, attributionHeaders());
    return;
  }
  if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
    json(res, 404, { error: { message: 'not found' } });
    return;
  }
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', async () => {
    if (!authorized(req)) {
      stats.blockedAuth++;
      json(res, 401, { error: { message: 'invalid channel token', type: 'auth_error', code: 'INVALID_CHANNEL_TOKEN' } });
      return;
    }
    stats.authorized++;
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { json(res, 400, { error: { message: 'bad json' } }); return; }
    if (body.model !== undefined && body.model !== null && body.model !== '' && body.model !== FROZEN_MODEL) {
      stats.blockedModel++;
      json(res, 422, { error: { message: `model '${body.model}' is not the frozen model for this channel token`, type: 'model_tamper', code: 'MODEL_NOT_FROZEN' } });
      return;
    }
    const upstreamBody = { ...body, model: FROZEN_MODEL, stream: false, temperature: FROZEN_TEMPERATURE };
    let upRes;
    let upJson;
    try {
      upRes = await fetch(`${UPSTREAM}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer test-upstream-key' },
        body: JSON.stringify(upstreamBody),
      });
      upJson = await upRes.json();
    } catch (e) {
      json(res, 502, { error: { message: `upstream unreachable: ${e.message}`, type: 'upstream_error', code: 'UPSTREAM_UNREACHABLE' } });
      return;
    }
    if (!upRes.ok) {
      json(res, 502, { error: { message: `upstream status ${upRes.status}`, type: 'upstream_error', code: 'UPSTREAM_ERROR' } });
      return;
    }
    stats.upstreamTotal++;
    stats.upstreamModels.push(upstreamBody.model);
    stats.upstreamTemperatures.push(upstreamBody.temperature);
    if (stats.upstreamRequests.length < 200) {
      stats.upstreamRequests.push({
        model: upstreamBody.model,
        temperature: upstreamBody.temperature,
        roles: Array.isArray(upstreamBody.messages) ? upstreamBody.messages.map((m) => m.role) : [],
        tools: Array.isArray(upstreamBody.tools) ? upstreamBody.tools.length : 0,
      });
    }
    const headers = attributionHeaders();
    const choice = upJson.choices && upJson.choices[0] ? upJson.choices[0] : { message: { role: 'assistant', content: '' }, finish_reason: 'stop' };
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive', ...headers });
      const id = `chatcmpl-r03-relay-${++seq}`;
      const created = Math.floor(Date.now() / 1000);
      const base = { id, object: 'chat.completion.chunk', created, model: FROZEN_MODEL };
      const send = (choices, extra = {}) => res.write(`data: ${JSON.stringify({ ...base, choices, ...extra })}\n\n`);
      send([{ index: 0, delta: { role: 'assistant' }, finish_reason: null }]);
      const msg = choice.message || {};
      if (typeof msg.content === 'string' && msg.content.length > 0) {
        send([{ index: 0, delta: { content: msg.content }, finish_reason: null }]);
      }
      if (Array.isArray(msg.tool_calls)) {
        for (let i = 0; i < msg.tool_calls.length; i++) {
          const tc = msg.tool_calls[i];
          send([{ index: 0, delta: { tool_calls: [{ index: i, id: tc.id, type: 'function', function: { name: tc.function.name, arguments: '' } }] }, finish_reason: null }]);
          send([{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: tc.function.arguments } }] }, finish_reason: null }]);
        }
      }
      const finish = choice.finish_reason || (Array.isArray(msg.tool_calls) ? 'tool_calls' : 'stop');
      const tail = [{ index: 0, delta: {}, finish_reason: finish }];
      if (upJson.usage) {
        send(tail, { usage: upJson.usage });
      } else {
        send(tail);
      }
      res.write('data: [DONE]\n\n');
      res.end();
    } else {
      json(res, 200, {
        id: upJson.id || `chatcmpl-r03-relay-${++seq}`,
        object: 'chat.completion',
        created: upJson.created || Math.floor(Date.now() / 1000),
        model: FROZEN_MODEL,
        choices: upJson.choices,
        usage: upJson.usage,
      }, headers);
    }
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`model-relay listening ${PORT}`));
