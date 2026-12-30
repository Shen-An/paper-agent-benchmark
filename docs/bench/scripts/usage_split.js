#!/usr/bin/env node
// 按「论文连通分量」划分 train / val / test，避免同一篇论文的题目跨 split 造成泄漏。
// 规则：两道题只要共享任意一篇锚点论文，就归入同一组；一组整体进同一个 split。
// 划分用确定性贪心：组按题量降序，依次放入当前「相对缺口」最大的桶。
'use strict';

function slugsOf(c) {
  const paths = ((c.retrievalAnchors || c.anchors || {}).paths) || [];
  const set = new Set();
  for (const p of paths) {
    const m = String(p).match(/papers\/([^/]+)\//);
    if (m) set.add(m[1]);
  }
  return [...set];
}

function assignUsageByPaper(cases, ratios = { train: 0.6, val: 0.2, test: 0.2 }) {
  const n = cases.length;
  const par = [...Array(n).keys()];
  const find = (x) => (par[x] === x ? x : (par[x] = find(par[x])));
  const uni = (a, b) => { a = find(a); b = find(b); if (a !== b) par[a] = b; };

  const firstBySlug = new Map();
  cases.forEach((c, i) => {
    for (const s of slugsOf(c)) {
      if (!firstBySlug.has(s)) firstBySlug.set(s, i);
      else uni(i, firstBySlug.get(s));
    }
  });

  const groups = new Map();
  cases.forEach((c, i) => {
    const r = find(i);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(c);
  });
  const list = [...groups.values()].sort((a, b) => b.length - a.length);

  const keys = ['train', 'val', 'test'];
  const target = {};
  const cur = {};
  keys.forEach((k) => { target[k] = n * ratios[k]; cur[k] = 0; });
  // 让整数取整后总数等于 n
  target.test = n - Math.round(target.train) - Math.round(target.val);

  for (const g of list) {
    let best = null;
    let bestScore = -Infinity;
    for (const k of keys) {
      const remain = target[k] - cur[k];
      // 相对缺口优先；缺口为负时按绝对值最小的惩罚
      const score = remain >= 0 ? remain / Math.max(target[k], 1) + 0.001 * remain : remain / Math.max(target[k], 1);
      if (score > bestScore) { bestScore = score; best = k; }
    }
    cur[best] += g.length;
    for (const c of g) c.usage = best;
  }

  // 兜底：任一桶为空时，把最大组挪过去（正常情况下不会触发）
  for (const k of keys) {
    if (cur[k] === 0) {
      const biggest = keys.reduce((a, b) => (cur[a] >= cur[b] ? a : b));
      if (biggest !== k) {
        const g = list.find((x) => x[0].usage === biggest);
        cur[biggest] -= g.length;
        cur[k] += g.length;
        g.forEach((c) => { c.usage = k; });
      }
    }
  }
  return { usage: cur, groups: list.length };
}

module.exports = { assignUsageByPaper, slugsOf };
