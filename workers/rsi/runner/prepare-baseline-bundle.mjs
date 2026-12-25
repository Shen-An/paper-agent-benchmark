#!/usr/bin/env node
// Pure Node replica of services/benchmark-platform/sandbox-runner/scripts/prepare-bundle.py assembly.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO = path.resolve(here, '../../..');
const DEFAULT_OUT = path.resolve(here, '../.docker-baseline');

function copyTree(src, dst) {
  const stat = fs.lstatSync(src);
  if (stat.isSymbolicLink()) throw new Error('symlink refused: ' + src);
  if (stat.isDirectory()) {
    fs.mkdirSync(dst, { recursive: true });
    for (const name of fs.readdirSync(src).sort()) copyTree(path.join(src, name), path.join(dst, name));
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, dst);
  }
}

export function assembleBaselineBundle(repoRoot, outDir) {
  const source = path.join(repoRoot, 'services/agents/paper-agent');
  const bundleSrc = path.join(source, 'bundle');
  const out = path.resolve(outDir);
  if (!fs.existsSync(bundleSrc) || !fs.existsSync(path.join(bundleSrc, 'plugins/paper-instructions'))) {
    throw new Error('paper-agent bundle sources not found under ' + source);
  }
  if (!fs.existsSync(path.join(source, 'AGENTS.md'))) throw new Error('AGENTS.md not found under ' + source);
  if (!fs.existsSync(path.join(source, '.dsh/skills'))) throw new Error('.dsh/skills not found under ' + source);
  fs.rmSync(out, { recursive: true, force: true });
  const bundleDir = path.join(out, 'bundle');
  copyTree(bundleSrc, bundleDir);
  const plugin = path.join(bundleDir, 'plugins/paper-instructions');
  fs.copyFileSync(path.join(source, 'AGENTS.md'), path.join(plugin, 'AGENTS.md'));
  copyTree(path.join(source, '.dsh/skills'), path.join(plugin, 'skills'));
  return bundleDir;
}

function main(argv) {
  let repo = DEFAULT_REPO;
  let out = DEFAULT_OUT;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--repo-root' && argv[i + 1]) repo = path.resolve(argv[++i]);
    else if (argv[i] === '--out' && argv[i + 1]) out = path.resolve(argv[++i]);
  }
  const bundleDir = assembleBaselineBundle(repo, out);
  console.log(JSON.stringify({ bundleDir, out, repoRoot: repo }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
