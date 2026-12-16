import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';

import { graphNeedsBuild, getGraph } from '../../kg.mjs';

let tmpRoot;
let cfg;

function setup() {
  tmpRoot = resolve(tmpdir(), `test-kg-fresh-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(resolve(tmpRoot, 'content', 'tasks'), { recursive: true });
  mkdirSync(resolve(tmpRoot, 'workspace', 'terence'), { recursive: true });
  mkdirSync(resolve(tmpRoot, 'skills', 'demo-skill'), { recursive: true });
  mkdirSync(resolve(tmpRoot, '.kg'), { recursive: true });

  cfg = {
    mgmtRoot: tmpRoot,
    outDir: resolve(tmpRoot, '.kg'),
    jsonlPath: resolve(tmpRoot, '.kg', 'graph.jsonl'),
  };
}

function bumpMtime(path, deltaMs) {
  const stat = statSync(path);
  const newMs = stat.mtimeMs + deltaMs;
  const seconds = newMs / 1000;
  utimesSync(path, seconds, seconds);
}

describe('graphNeedsBuild & getGraph staleness auto-rebuild', () => {
  beforeEach(setup);
  afterEach(() => rmSync(tmpRoot, { recursive: true, force: true }));

  it('returns true when jsonlPath does not exist', () => {
    assert.equal(graphNeedsBuild(cfg), true);
  });

  it('returns false when jsonlPath is newer than all sources', () => {
    writeFileSync(resolve(tmpRoot, 'content/tasks/task_test.md'), '---\nid: task_test\ntype: task\n---\n');
    writeFileSync(cfg.jsonlPath, '');
    bumpMtime(cfg.jsonlPath, 60_000);

    assert.equal(graphNeedsBuild(cfg), false);
  });

  it('returns true when a content markdown file is newer than jsonlPath', () => {
    writeFileSync(cfg.jsonlPath, '');
    const note = resolve(tmpRoot, 'content/tasks/task_test.md');
    writeFileSync(note, '---\nid: task_test\ntype: task\n---\n');
    bumpMtime(note, 60_000);

    assert.equal(graphNeedsBuild(cfg), true);
  });

  it('returns true when a workspace markdown file is newer than jsonlPath', () => {
    writeFileSync(cfg.jsonlPath, '');
    const ws = resolve(tmpRoot, 'workspace/terence/note_scratch.md');
    writeFileSync(ws, '---\nid: note_scratch\ntype: note\n---\n');
    bumpMtime(ws, 60_000);

    assert.equal(graphNeedsBuild(cfg), true);
  });

  it('returns true when a skills markdown file is newer than jsonlPath', () => {
    writeFileSync(cfg.jsonlPath, '');
    const sk = resolve(tmpRoot, 'skills/demo-skill/SKILL.md');
    writeFileSync(sk, '---\nname: demo-skill\nowner: terence\n---\n');
    bumpMtime(sk, 60_000);

    assert.equal(graphNeedsBuild(cfg), true);
  });

  it('respects no-rebuild flag when projection exists', () => {
    writeFileSync(cfg.jsonlPath, '');
    const f = resolve(tmpRoot, 'content/tasks/task_a.md');
    writeFileSync(f, '---\nid: task_a\ntype: task\n---\n');
    bumpMtime(f, 60_000);
    assert.equal(graphNeedsBuild(cfg), true);
    const g = getGraph(cfg, { 'no-rebuild': true });
    assert.equal(g.nodes.size, 0);
  });

  it('handles concurrent parallel getGraph calls against stale projection without lock errors', async () => {
    writeFileSync(cfg.jsonlPath, '');
    const f = resolve(tmpRoot, 'content/tasks/task_parallel.md');
    writeFileSync(f, '---\nid: task_parallel\ntype: task\ntitle: Parallel\ncreated_at: 2026-12-16\nupdated_at: 2026-12-16\nstatus: ready\n---\n');
    bumpMtime(f, 60_000);

    const results = await Promise.all(
      Array.from({ length: 6 }, () => Promise.resolve().then(() => getGraph(cfg, {})))
    );
    for (const g of results) {
      assert.ok(g.nodes.has('mgmt:task_parallel'));
    }
  });
});
