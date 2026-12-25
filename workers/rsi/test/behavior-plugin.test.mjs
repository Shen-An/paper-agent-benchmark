import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../../../', import.meta.url)));
const PLUGIN_DIR = path.join(
  REPO_ROOT,
  'services/agents/paper-agent/bundle/plugins/paper-instructions',
);
const AGENTS_MD = path.join(REPO_ROOT, 'services/agents/paper-agent/AGENTS.md');
const INDEX_JS = path.join(PLUGIN_DIR, 'index.js');
const BEHAVIOR_MD = path.join(PLUGIN_DIR, 'prompts/paper-behavior.md');

async function stagePlugin(behaviorText) {
  const dir = await mkdtemp(path.join(tmpdir(), 'paper-instructions-'));
  const pluginDir = path.join(dir, 'plugin');
  await mkdir(path.join(pluginDir, 'prompts'), { recursive: true });
  await cp(INDEX_JS, path.join(pluginDir, 'index.js'));
  await cp(AGENTS_MD, path.join(pluginDir, 'AGENTS.md'));
  if (behaviorText === undefined) {
    await cp(BEHAVIOR_MD, path.join(pluginDir, 'prompts/paper-behavior.md'));
  } else {
    await writeFile(path.join(pluginDir, 'prompts/paper-behavior.md'), behaviorText, 'utf8');
  }
  return { dir, pluginDir };
}

function collectingContext() {
  const sections = [];
  return {
    sections,
    ctx: {
      systemPrompt: {
        section(obj) {
          sections.push(obj);
        },
      },
    },
  };
}

test('paper-instructions plugin registers instructions and behavior sections in order', async () => {
  const { dir, pluginDir } = await stagePlugin(undefined);
  try {
    const mod = await import(pathToFileURL(path.join(pluginDir, 'index.js')).href);
    assert.equal(mod.name, 'paper-instructions');
    assert.deepEqual(mod.inject, ['systemPrompt']);

    const { ctx, sections } = collectingContext();
    mod.apply(ctx);

    assert.equal(sections.length, 2);
    const [instructions, behavior] = sections;
    assert.equal(instructions.name, 'paper-agent:instructions');
    assert.equal(behavior.name, 'paper-agent:behavior');
    assert.ok(instructions.order < behavior.order, 'instructions section must precede behavior section');
    assert.equal(instructions.order, 3300);
    assert.equal(behavior.order, 3310);
    assert.equal(instructions.interpolate, false);
    assert.equal(behavior.interpolate, false);

    const expectedInstructions = await readFile(AGENTS_MD, 'utf8');
    const expectedBehavior = await readFile(BEHAVIOR_MD, 'utf8');
    assert.ok(expectedBehavior.trim().length > 0, 'behavior prompt must not be empty');
    assert.equal(instructions.text, expectedInstructions);
    assert.equal(behavior.text, expectedBehavior);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('behavior section keeps template-looking text verbatim (interpolate: false)', async () => {
  const literal = '前缀 ${process.env.MUST_NOT_EXPAND} 后缀\n';
  const { dir, pluginDir } = await stagePlugin(literal);
  try {
    const mod = await import(pathToFileURL(path.join(pluginDir, 'index.js')).href);
    const { ctx, sections } = collectingContext();
    mod.apply(ctx);

    const behavior = sections.find((section) => section.name === 'paper-agent:behavior');
    assert.ok(behavior, 'behavior section must be registered');
    assert.equal(behavior.interpolate, false);
    assert.ok(behavior.text.includes('${process.env.MUST_NOT_EXPAND}'));
    assert.equal(behavior.text, literal);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
