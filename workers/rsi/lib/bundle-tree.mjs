// R06 shared bundle-tree helpers.
//
// ARSI's application.harness loads only a solver resource root (plugins/,
// skills/, ...) while the platform's canonical bundle digest covers the full
// assembled bundle (bundle.yaml / agent.yaml / dependencies.lock + plugins/).
// Every component that derives a candidate identity (evaluator, target guard,
// persist, workspace) must therefore compare full overlaid trees: the baseline
// full bundle with the harness-root candidate files laid on top.

import fs from 'node:fs';
import nodePath from 'node:path';

/** Read the full assembled bundle directory (bundle.yaml/agent.yaml/... + plugins/) as a FileTreeArtifact. */
export function loadBaselineBundleTree(bundleDir) {
  const files = [];
  function walk(dir, relBase) {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = nodePath.join(dir, name);
      const stat = fs.lstatSync(full);
      if (stat.isSymbolicLink()) throw new Error('symlink refused in baselineBundleDir: ' + full);
      const rel = relBase ? relBase + '/' + name : name;
      if (stat.isDirectory()) walk(full, rel);
      else if (stat.isFile()) files.push({ path: rel, mode: 0o644, base64: fs.readFileSync(full).toString('base64') });
    }
  }
  walk(bundleDir, '');
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { kind: 'file-tree', files };
}

/** Overlay harness-root candidate files onto full baseline bundle tree (candidate wins). */
export function overlayTree(baseTree, overlay) {
  const byPath = new Map(baseTree.files.map((f) => [f.path, f]));
  for (const f of overlay.files) {
    byPath.set(f.path, { path: f.path, mode: (f.mode & 0o777) || 0o644, base64: f.base64 });
  }
  const files = [...byPath.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { kind: 'file-tree', files };
}
