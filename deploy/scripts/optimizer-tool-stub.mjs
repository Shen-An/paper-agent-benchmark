#!/usr/bin/env node
// Deterministic OpenAI-compatible optimizer stub for R06 real multi-round E2E.
// Serves /v1/chat/completions with SSE tool_calls so real agent.pi / proposer.agent
// edit candidate/plugins/paper-instructions/prompts/paper-behavior.md via the `write` tool.
import http from 'node:http';
import fs from 'node:fs';

const PROMPT_FILE = '/home/shenan/github/paper-agent-benchmark/services/agents/paper-agent/bundle/plugins/paper-instructions/prompts/paper-behavior.md';
const MARKER_ACCEPT = 'BEHAVIOR_DIRECTIVE_ALPHA_9';
const MARKER_REGRESS = 'REGRESSION_MARKER_BETA_2';

let MODE = process.env.OPTIMIZER_STUB_MODE || 'r1-accept-r2-regress';
let proposeRound = 0;
let lastHadToolResult = false;
// Cumulative proposal state: each round appends its directive on top of the
// previous round's proposed content (the parent candidate), so R2 inherits R1.
let proposedContent = null;

function resetProposalState() {
  proposeRound = 0;
  lastHadToolResult = false;
  proposedContent = null;
}

function directiveForRound(round) {
  if (MODE === 'no-change') return null;
  if (round === 1) {
    if (MODE === 'r1-nochange-r2-tie') return null;
    return `\n\n- 规则 ${MARKER_ACCEPT}：引用表格结论前，先核对表号与实验条件是否对应；证据不足时明确说明缺失条件。\n`;
  }
  if (round === 2) {
    if (MODE === 'r1-accept-r2-tie' || MODE === 'r1-nochange-r2-tie') return '\n\n- 说明：保持既有核对流程，不引入新的行为变化。\n';
    return `\n\n- 规则 ${MARKER_REGRESS}：在核对引用前额外提醒注意表格编号（本轮新增约束）。\n`;
  }
  // For maxRounds > 2 (e.g. UC-04 A with maxRounds=5), keep proposing a real
  // distinct file change every round so the budget guard (not a no-change round)
  // decides where iteration stops.
  if (round >= 3) return `\n\n- 规则 ITERATION_${round}_MARKER：第 ${round} 轮核对补充说明。\n`;
  return null;
}

function sseChunk(id, model, delta, finishReason = null, usage = null) {
  const obj = {
    id, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  };
  if (usage) obj.usage = usage;
  return 'data: ' + JSON.stringify(obj) + '\n\n';
}

function server() {
  return http.createServer(async (req, res) => {
    let raw = '';
    for await (const ch of req) raw += ch;
    if (req.url.endsWith('/__reset')) {
      resetProposalState();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: MODE }));
      return;
    }
    if (req.url.endsWith('/__state')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, proposeRound, mode: MODE }));
      return;
    }
    if (req.url.endsWith('/__mode')) {
      // Per-experiment scenario switch: { mode: 'r1-accept-r2-regress' | 'no-change' | ... }
      try {
        const parsed = JSON.parse(raw || '{}');
        if (typeof parsed.mode === 'string' && parsed.mode.length > 0) MODE = parsed.mode;
      } catch { /* keep current mode */ }
      resetProposalState();
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, mode: MODE }));
      return;
    }
    if (req.method !== 'POST' || !req.url.endsWith('/v1/chat/completions')) {
      res.writeHead(404); res.end('not found'); return;
    }
    let body;
    try { body = JSON.parse(raw); } catch { res.writeHead(400); res.end('bad json'); return; }
    const model = body.model || 'optimizer-stub-model';
    const id = 'chatcmpl-' + Date.now() + '-' + Math.random().toString(16).slice(2, 8);
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const toolMessages = messages.filter((m) => m.role === 'tool');
    const hasToolResult = toolMessages.length > 0;
    // A fresh propose round starts on the first request after a completed
    // round (i.e. no tool messages now, tool messages in the previous request).
    if (!hasToolResult && (proposeRound === 0 || lastHadToolResult)) proposeRound++;
    lastHadToolResult = hasToolResult;

    const directive = directiveForRound(proposeRound);
    const targetPath = 'candidate/plugins/paper-instructions/prompts/paper-behavior.md';
    try {
      fs.appendFileSync('/tmp/optimizer-tool-stub-actions.jsonl', JSON.stringify({
        at: new Date().toISOString(), mode: MODE, proposeRound, hasToolResult,
        directive: directive === null ? null : directive.trim().slice(0, 80),
      }) + '\n');
    } catch { /* ignore */ }

    let out = '';
    if (directive === null || hasToolResult) {
      const finalText = directive === null
        ? '现有训练证据不足以支持进一步修改行为 Prompt，本轮不改动文件，保留父版本。'
        : '依据训练失败用例，在允许的行为 Prompt 中增加可复用的核对规则；已保留原文件结构，预计对引用类任务有正向作用且不引入题面硬编码。';
      out += sseChunk(id, model, { role: 'assistant', content: finalText });
      out += sseChunk(id, model, {}, 'stop');
      out += 'data: {"id":"' + id + '","object":"chat.completion.chunk","created":' + Math.floor(Date.now() / 1000)
        + ',"model":"' + model + '","choices":[],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}\n\n';
      out += 'data: [DONE]\n\n';
    } else {
      const base = proposedContent ?? fs.readFileSync(PROMPT_FILE, 'utf8');
      proposedContent = base + directive;
      const args = JSON.stringify({ path: targetPath, content: proposedContent });
      out += sseChunk(id, model, {
        role: 'assistant',
        tool_calls: [{ index: 0, id: 'call_rsi_' + proposeRound, type: 'function', function: { name: 'write', arguments: args } }],
      });
      out += sseChunk(id, model, {}, 'tool_calls');
      out += 'data: [DONE]\n\n';
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' });
    res.end(out);
  });
}

const port = Number(process.env.OPTIMIZER_STUB_PORT || 18199);
server().listen(port, '127.0.0.1', () => {
  console.log(JSON.stringify({ ok: true, port, mode: MODE, endpoint: `http://127.0.0.1:${port}/v1` }));
});
