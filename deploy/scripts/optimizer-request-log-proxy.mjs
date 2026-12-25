#!/usr/bin/env node
// Full-request logging proxy for the R06 UC-05 optimizer audit.
//
// Forwards every /v1/chat/completions request byte-for-byte to the configured
// upstream (the role-aware optimizer stub, or a real LLM endpoint) and writes
// the complete request body to the audit directory so audit-canaries.py can
// prove no VAL/TEST canary ever reached the optimizer.
//
// Authorization / API key headers are deliberately NOT persisted: the audit
// only needs the prompt/tool content. A short header allowlist is recorded.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const UPSTREAM = process.env.OPTIMIZER_PROXY_UPSTREAM || 'http://127.0.0.1:18198';
const PORT = Number(process.env.OPTIMIZER_PROXY_PORT || 18197);
const LOG_DIR = process.env.OPTIMIZER_REQUEST_LOG_DIR || '/tmp/rsi-optimizer-requests';

fs.mkdirSync(LOG_DIR, { recursive: true });
let seq = 0;
const index = [];

function redactHeaderValue(name, value) {
  if (/authorization|api[-_]?key|token|secret|cookie/i.test(name)) return '<redacted>';
  return value;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'GET' && req.url === '/__health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, upstream: UPSTREAM, logDir: LOG_DIR, requests: seq }));
    return;
  }
  if (req.method === 'GET' && req.url === '/__index') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ requests: index }));
    return;
  }
  const chunks = [];
  for await (const ch of req) chunks.push(ch);
  const raw = Buffer.concat(chunks);
  const isCompletion = req.method === 'POST' && req.url.startsWith('/v1/chat/completions');

  if (isCompletion) {
    seq += 1;
    const n = String(seq).padStart(4, '0');
    const file = path.join(LOG_DIR, n + '.json');
    let parsed = null;
    try { parsed = JSON.parse(raw.toString('utf8')); } catch { /* keep raw */ }
    const record = {
      seq: seq,
      at: new Date().toISOString(),
      method: req.method,
      url: req.url,
      headers: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, redactHeaderValue(k, v)])),
      body: parsed !== null ? parsed : raw.toString('utf8'),
    };
    fs.writeFileSync(file, JSON.stringify(record, null, 1), 'utf8');
    index.push({ seq, file: n + '.json', at: record.at, bytes: raw.length });
    fs.writeFileSync(path.join(LOG_DIR, 'index.json'), JSON.stringify({ upstream: UPSTREAM, requests: index }, null, 1), 'utf8');
  }

  const upstreamUrl = new URL(req.url, UPSTREAM);
  const headers = { ...req.headers };
  delete headers.host;
  delete headers['content-length'];
  const upstreamReq = http.request(upstreamUrl, { method: req.method, headers }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  upstreamReq.on('error', (err) => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'optimizer proxy upstream error', code: 'PROXY_UPSTREAM_ERROR' } }));
  });
  upstreamReq.end(raw);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(JSON.stringify({ ok: true, port: PORT, upstream: UPSTREAM, logDir: LOG_DIR }));
});
