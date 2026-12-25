#!/usr/bin/env node
// Role-aware OpenAI-compatible optimizer stub for the R06 UC-05 real-chain smoke.
//
// The real ARSI plugins (agent.pi + proposer.agent + memory.experience +
// reflection.agent) drive this stub over /v1/chat/completions. The stub looks
// at the system prompt and the conversation so far and answers each role with
// the SSE tool_calls that role needs, so every real plugin stage completes:
//
//   proposer      -> write(candidate/.../paper-behavior.md)  (R1 adds ALPHA_9)
//   reflection    -> bash(append a revision note to candidate/resources/proposer/prompt)
//   memory lead   -> submit_result({tasks: one per call})
//   memory analy  -> memory_read -> material_path -> memory_write -> submit_result
//   memory organ. -> submit_result({reviewed:true})
//   recommender   -> memory_search -> memory_read -> submit_result({observationIds})
//
// It is a deterministic test fixture, NOT a real LLM. Verification reports must
// say so. It never reads grader internals: the only file it reads is the
// baseline behavior prompt it proposes edits on top of.
import http from 'node:http';
import fs from 'node:fs';

const PROMPT_FILE = process.env.UC05_BASELINE_PROMPT
  || '/home/shenan/github/paper-agent-benchmark/services/agents/paper-agent/bundle/plugins/paper-instructions/prompts/paper-behavior.md';
const TARGET_PROMPT = 'candidate/plugins/paper-instructions/prompts/paper-behavior.md';
const REFLECTION_PROMPT = 'candidate/resources/proposer/prompt';

const MARKER_ACCEPT = 'BEHAVIOR_DIRECTIVE_ALPHA_9';

let MODE = process.env.OPTIMIZER_SMART_MODE || 'uc05';
let proposeRound = 0;
let proposedContent = null;
const actions = [];

function resetState() {
  proposeRound = 0;
  proposedContent = null;
  actions.length = 0;
}

function extractText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content.map((p) => (typeof p === 'string' ? p : (p && typeof p.text === 'string' ? p.text : ''))).join('\n');
  }
  return '';
}

function lastUser(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i] && messages[i].role === 'user') return extractText(messages[i].content);
  }
  return '';
}

function systemText(messages) {
  return messages.filter((m) => m && m.role === 'system').map((m) => extractText(m.content)).join('\n');
}

function toolResultTexts(messages) {
  return messages.filter((m) => m && m.role === 'tool').map((m) => extractText(m.content));
}

function parseJsonLoose(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text); } catch { /* fall through */ }
  // pi custom tools return the JSON as text; some wrappers prefix it.
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch { /* ignore */ }
  }
  return null;
}

/** Parse the JSON object appended to a role prompt (last line of the user message). */
function trailingJson(text) {
  if (typeof text !== 'string') return null;
  const lines = text.trimEnd().split('\n');
  for (let i = lines.length - 1; i >= Math.max(0, lines.length - 4); i--) {
    const candidate = lines.slice(i).join('\n').trim();
    if (candidate.startsWith('{')) {
      try { return JSON.parse(candidate); } catch { /* continue */ }
    }
  }
  const start = text.indexOf('{');
  if (start >= 0) {
    try { return JSON.parse(text.slice(start)); } catch { /* ignore */ }
  }
  return null;
}

function firstUserText(messages) {
  for (const m of messages) {
    if (m && m.role === 'user') return extractText(m.content);
  }
  return '';
}

function detectRole(system, firstUser) {
  // pi sends its own harness prompt as system/developer and the ARSI role prompt
  // as the FIRST user message. Later user/tool messages can embed other roles'
  // text (e.g. the Recommender's context contains the proposer task), so only
  // the first user message is a reliable role marker.
  const hay = system + '\n' + firstUser;
  if (hay.includes('# Memory consolidation plan')) return 'memory-lead';
  if (hay.includes('# Memory Analyzer')) return 'memory-analyzer';
  if (hay.includes('# Memory Organizer')) return 'memory-organizer';
  if (hay.includes('# Memory Recommender')) return 'recommender';
  if (hay.includes('Propose candidate improvements')) return 'proposer';
  if (hay.includes('Propose revisions to the authorized resources')) return 'reflection';
  return 'unknown';
}

function alreadyCalled(messages) {
  const names = [];
  for (const m of messages) {
    if (m && m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) names.push(tc?.function?.name || tc?.name || '');
    }
  }
  return names;
}

function plan(messages) {
  const system = systemText(messages);
  const user = lastUser(messages);
  const role = detectRole(system, firstUserText(messages));
  const done = alreadyCalled(messages);

  if (role === 'proposer') {
    if (done.includes('write')) return { role, kind: 'final', text: '依据训练失败证据，在授权行为提示中追加一条可复用规则。' };
    proposeRound += 1;
    const base = proposedContent ?? fs.readFileSync(PROMPT_FILE, 'utf8');
    let addition = '';
    if (MODE === 'uc05') {
      addition = proposeRound === 1
        ? `\n\n- 规则 ${MARKER_ACCEPT}：在引用或作答前，先核对行为准则要求；若证据不足须明确说明缺失条件。\n`
        : '\n\n- 说明：保持既有的核对流程，不引入新的行为变化。\n';
    }
    proposedContent = base + addition;
    return {
      role, kind: 'tool', name: 'write',
      args: { path: TARGET_PROMPT, content: proposedContent },
      id: 'call_rsi_write_' + proposeRound,
    };
  }

  if (role === 'reflection') {
    if (done.includes('bash')) {
      return { role, kind: 'final', text: '训练证据显示基线未满足核对要求；在 proposer 提示中补充一条执行前核对规则，预期让后续提议保留既有核对流程，具体效果仍需后续轮次验证。' };
    }
    const note = '修订：提议前先对照训练失败证据核对既有行为规则是否被完整遵循；不引入题面硬编码。';
    return {
      role, kind: 'tool', name: 'bash',
      args: { command: `printf '\\n\\n<!-- ${note} -->\\n' >> ${REFLECTION_PROMPT} && tail -c 300 ${REFLECTION_PROMPT}` },
      id: 'call_rsi_reflection_1',
    };
  }

  if (role === 'memory-lead') {
    if (done.includes('submit_result')) return { role, kind: 'final', text: '分析计划已提交。' };
    const data = trailingJson(user) || {};
    const calls = Array.isArray(data.calls) ? data.calls : [];
    const tasks = calls.map((c, i) => ({
      calls: [{ origin: c.origin, callId: c.callId }],
      focus: `提取训练调用 ${c.callId} 中可复用的失败经验与核对规则。`,
    }));
    return {
      role, kind: 'tool', name: 'submit_result',
      args: { tasks },
      id: 'call_rsi_lead_1',
    };
  }

  if (role === 'memory-analyzer') {
    const data = trailingJson(user) || {};
    const task = data.task || {};
    const assigned = Array.isArray(task.calls) && task.calls[0] ? task.calls[0] : null;
    if (!assigned) {
      if (done.includes('submit_result')) return { role, kind: 'final', text: '无可审查调用。' };
      return { role, kind: 'tool', name: 'submit_result', args: { reviewed: true, report: '无可审查调用。' }, id: 'call_rsi_analyzer_done' };
    }
    if (!done.includes('memory_read')) {
      return {
        role, kind: 'tool', name: 'memory_read',
        args: { origin: assigned.origin, callId: assigned.callId },
        id: 'call_rsi_analyzer_read_1',
      };
    }
    let materials = [];
    for (const text of toolResultTexts(messages)) {
      const parsed = parseJsonLoose(text);
      if (parsed && Array.isArray(parsed.materials)) materials = parsed.materials;
    }
    const refs = materials.map((m) => m && m.ref).filter((r) => typeof r === 'string');
    if (refs.length && !done.includes('material_path')) {
      return {
        role, kind: 'tool', name: 'material_path',
        args: { ref: refs[0] },
        id: 'call_rsi_analyzer_material_1',
      };
    }
    // Inspect the published material copy with the native read tool so the
    // training feedback (including the TRAIN positive-control marker) actually
    // enters the optimizer conversation as evidence.
    let materialPath = '';
    for (const text of toolResultTexts(messages)) {
      const parsed = parseJsonLoose(text);
      if (parsed && typeof parsed.path === 'string' && parsed.ref) materialPath = parsed.path;
    }
    if (materialPath && !done.includes('read')) {
      return {
        role, kind: 'tool', name: 'read',
        args: { path: materialPath, limit: 200 },
        id: 'call_rsi_analyzer_read_material_1',
      };
    }
    if (!done.includes('memory_write')) {
      const topic = `训练证据 ${assigned.callId}`;
      // Quote the actual failure feedback observed in the material copy; if the
      // material did not contain it, the finding stays generic (the positive
      // control then correctly fails instead of being hard-coded).
      const allToolText = toolResultTexts(messages).join('\n');
      const reasonMatch = /缺少必备关键词「([^」]+)」/.exec(allToolText);
      const reasonNote = reasonMatch
        ? `（判分器反馈缺少必备关键词「${reasonMatch[1]}」）`
        : '';
      const observation = {
        finding: `训练运行 ${assigned.callId} 暴露基线在关键要求上失败${reasonNote}；可复用经验是作答前先核对行为准则，再给出结论。`,
        conditions: { step: 'train', origin: String(assigned.origin || '') },
        advice: '在行为提示中保留核对流程，并在证据不足时明确说明缺失条件。',
      };
      if (refs.length) observation.evidence = [refs[0]];
      return {
        role, kind: 'tool', name: 'memory_write',
        args: { topic, keywords: ['训练证据', '核对规则', '失败经验'], changes: [{ op: 'add_observation', observation }] },
        id: 'call_rsi_analyzer_write_1',
      };
    }
    if (!done.includes('submit_result')) {
      return {
        role, kind: 'tool', name: 'submit_result',
        args: { reviewed: true, report: `已审查训练调用 ${assigned.callId} 并记录一条失败经验。` },
        id: 'call_rsi_analyzer_submit_1',
      };
    }
    return { role, kind: 'final', text: '审查结果已提交。' };
  }

  if (role === 'memory-organizer') {
    if (done.includes('submit_result')) return { role, kind: 'final', text: '整理报告已提交。' };
    return {
      role, kind: 'tool', name: 'submit_result',
      args: { reviewed: true, report: '各分析任务已完成并记录一条训练失败经验，无冲突需要合并。' },
      id: 'call_rsi_organizer_1',
    };
  }

  if (role === 'recommender') {
    if (!done.includes('memory_search')) {
      return { role, kind: 'tool', name: 'memory_search', args: { page: 1 }, id: 'call_rsi_rec_search_1' };
    }
    let topics = [];
    let observations = [];
    for (const text of toolResultTexts(messages)) {
      const parsed = parseJsonLoose(text);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) {
          if (entry && typeof entry === 'object' && entry.id && Array.isArray(entry.observations)) {
            for (const o of entry.observations) if (o && o.id) observations.push(o.id);
          } else if (entry && typeof entry === 'object' && entry.id) {
            topics.push(entry.id);
          }
        }
      }
    }
    if (!done.includes('memory_read') && topics.length) {
      return { role, kind: 'tool', name: 'memory_read', args: { ids: topics.slice(0, 5) }, id: 'call_rsi_rec_read_1' };
    }
    if (!done.includes('submit_result')) {
      return {
        role, kind: 'tool', name: 'submit_result',
        args: { observationIds: observations.slice(0, 3) },
        id: 'call_rsi_rec_submit_1',
      };
    }
    return { role, kind: 'final', text: '已提交推荐的经验条目。' };
  }

  // Unknown role: finish without tools.
  return { role, kind: 'final', text: '完成。' };
}

function sseChunk(id, model, delta, finishReason = null, usage = null) {
  const obj = {
    id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) obj.usage = usage;
  return 'data: ' + JSON.stringify(obj) + '\n\n';
}

function respond(res, model, decision) {
  const id = 'chatcmpl-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
  let out = '';
  if (decision.kind === 'tool') {
    out += sseChunk(id, model, {
      role: 'assistant',
      tool_calls: [{
        index: 0, id: decision.id || ('call_rsi_' + Date.now()), type: 'function',
        function: { name: decision.name, arguments: JSON.stringify(decision.args) },
      }],
    });
    out += sseChunk(id, model, {}, 'tool_calls');
  } else {
    out += sseChunk(id, model, { role: 'assistant', content: decision.text || '' });
    out += sseChunk(id, model, {}, 'stop');
  }
  out += 'data: {"id":"' + id + '","object":"chat.completion.chunk","created":' + Math.floor(Date.now() / 1000)
    + ',"model":"' + model + '","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n';
  out += 'data: [DONE]\n\n';
  res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
  res.end(out);
}

const server = http.createServer(async (req, res) => {
  let raw = '';
  for await (const ch of req) raw += ch;
  if (req.url.endsWith('/__reset')) {
    resetState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: MODE }));
    return;
  }
  if (req.url.endsWith('/__state')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: MODE, proposeRound, actions }));
    return;
  }
  if (req.url.endsWith('/__mode')) {
    try {
      const parsed = JSON.parse(raw || '{}');
      if (typeof parsed.mode === 'string' && parsed.mode.length > 0) MODE = parsed.mode;
    } catch { /* keep */ }
    resetState();
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, mode: MODE }));
    return;
  }
  if (req.method !== 'POST' || !req.url.endsWith('/v1/chat/completions')) {
    res.writeHead(404); res.end('not found'); return;
  }
  let body;
  try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end('bad json'); return; }
  const model = body.model || 'optimizer-smart-stub';
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const decision = plan(messages);
  actions.push({ at: new Date().toISOString(), role: decision.role, kind: decision.kind, name: decision.name || null });
  try { fs.appendFileSync(process.env.UC05_STUB_ACTIONS_LOG || '/tmp/uc05-optimizer-stub-actions.jsonl', JSON.stringify(actions[actions.length - 1]) + '\n'); } catch { /* ignore */ }
  respond(res, model, decision);
});

const port = Number(process.env.OPTIMIZER_SMART_PORT || 18198);
server.listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ ok: true, port, mode: MODE, endpoint: `http://127.0.0.1:${port}/v1` }));
});
