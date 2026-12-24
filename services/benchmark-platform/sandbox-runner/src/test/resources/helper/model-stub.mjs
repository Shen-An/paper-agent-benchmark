// Test-only upstream OpenAI-compatible stub (runs in pa-r03-model-stub-test on the platform test net).
// Deterministic two/three-turn tool-calling state machine used to prove DSH really calls the
// `skill`, `read` and (optionally) `write` tools inside the sandbox.
import http from 'node:http';

const PORT = Number(process.env.STUB_PORT || 18099);
const MODEL = process.env.STUB_MODEL || 'frozen-model';
let seq = 0;
let toolSeq = 0;
const stats = { requests: 0, requestsWithTools: 0, toolCallsEmitted: [], upstreamSeenModels: [], upstreamSeenTemperatures: [], lastToolNames: [], perRequest: [] };

function json(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((c) => (typeof c === 'string' ? c : c.text || '')).join('');
  return '';
}

function findMarker(messages, regex, fallback) {
  for (const m of messages) {
    const t = textOf(m.content);
    const hit = t.match(regex);
    if (hit) return hit[1];
  }
  return fallback;
}

function toolResultText(messages) {
  return messages.filter((m) => m.role === 'tool').map((m) => textOf(m.content)).join('\n');
}

function toolCallResponse(name, args) {
  const id = `call_r03_${++toolSeq}`;
  return {
    id: `chatcmpl-r03-stub-${++seq}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: null, tool_calls: [{ id, type: 'function', function: { name, arguments: JSON.stringify(args) } }] },
      finish_reason: 'tool_calls',
    }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function finalResponse(text) {
  return {
    id: `chatcmpl-r03-stub-${++seq}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: MODEL,
    choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 },
  };
}

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => { raw += c; });
  req.on('end', () => {
    if (req.method === 'GET' && req.url.endsWith('/models')) {
      json(res, 200, { object: 'list', data: [{ id: MODEL, object: 'model' }] });
      return;
    }
    if (req.method === 'GET' && req.url.endsWith('/__test/stats')) {
      json(res, 200, stats);
      return;
    }
    if (req.method === 'POST' && req.url.endsWith('/__test/reset')) {
      stats.requests = 0; stats.requestsWithTools = 0; stats.toolCallsEmitted = [];
      stats.upstreamSeenModels = []; stats.upstreamSeenTemperatures = []; stats.lastToolNames = []; stats.perRequest = [];
      json(res, 200, { ok: true });
      return;
    }
    if (req.method !== 'POST' || !req.url.endsWith('/chat/completions')) {
      json(res, 404, { error: { message: 'not found' } });
      return;
    }
    let body;
    try { body = JSON.parse(raw || '{}'); } catch { json(res, 400, { error: { message: 'bad json' } }); return; }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const tools = Array.isArray(body.tools) ? body.tools : [];
    stats.requests++;
    stats.upstreamSeenModels.push(body.model);
    stats.upstreamSeenTemperatures.push(body.temperature);
    if (stats.perRequest.length < 200) {
      stats.perRequest.push({ model: body.model, temperature: body.temperature, stream: body.stream === true, roles: messages.map((m) => m.role), tools: tools.length });
    }
    if (tools.length === 0) {
      json(res, 200, finalResponse('SANDBOX_FINAL_OK direct-answer'));
      return;
    }
    stats.requestsWithTools++;
    const toolMessages = messages.filter((m) => m.role === 'tool');
    const caseId = findMarker(messages, /用例编号：\s*([A-Za-z0-9._-]+)/, 'unknown');
    const payload = findMarker(messages, /ARTIFACT_PAYLOAD=([A-Za-z0-9._:-]+)/, null);
    const stage = toolMessages.length;
    let response;
    if (stage === 0) {
      stats.toolCallsEmitted.push('skill');
      response = toolCallResponse('skill', { name: 'citation-check' });
    } else if (stage === 1) {
      stats.toolCallsEmitted.push('read');
      response = toolCallResponse('read', { file_path: '/workspace/wiki/read/index.md', offset: 1, limit: 40 });
    } else if (stage === 2 && payload) {
      stats.toolCallsEmitted.push('write');
      response = toolCallResponse('write', { file_path: `/workspace/run/artifacts/${caseId}/answer.md`, content: `${payload}\n` });
    } else {
      const allToolText = toolResultText(messages);
      const titleLine = (allToolText.match(/(?:^|\n)\s*\d+:\s*(# 论文知识库.*?)(?:\n|$)/) || [null, '# 论文知识库'])[1].trim();
      const readConfirmed = allToolText.includes('论文知识库') && allToolText.includes('/workspace/wiki/read/index.md');
      const skillConfirmed = allToolText.includes('<skill_content name="citation-check">');
      const writeConfirmed = allToolText.includes('Created file') || allToolText.includes('Updated file');
      const parts = [
        'SANDBOX_FINAL_OK',
        `CASE_ID=${caseId}`,
        `TITLE_LINE=${titleLine}`,
        `READ_CONFIRMED=${readConfirmed}`,
        `SKILL_CONFIRMED=${skillConfirmed}`,
        `WRITE_CONFIRMED=${payload ? writeConfirmed : 'n/a'}`,
        `ARTIFACT_PAYLOAD=${payload || 'none'}`,
        'TransferAttack 讨论对抗样本的迁移攻击：利用梯度、输入变换、目标函数、模型与集成等角度提高跨模型迁移性，并在留出模型上验证。',
      ];
      response = finalResponse(parts.join(' '));
    }
    json(res, 200, response);
  });
});
server.listen(PORT, '0.0.0.0', () => console.log(`model-stub listening ${PORT}`));
