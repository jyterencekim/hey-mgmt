import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndexes } from '../indexer.mjs';
import {
  appendWhereAmISnapLog,
  checkOffClosedTaskInDailyPlan,
  mutateDailyPlan,
  readDailyPlanAndLog,
} from '../daily-plan.mjs';

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-daily-plan-'));
  mkdirSync(join(root, 'content/vocab'), { recursive: true });
  mkdirSync(join(root, 'content/tasks/2026/12'), { recursive: true });
  mkdirSync(join(root, 'workspace/lead/logs'), { recursive: true });

  writeFileSync(
    join(root, 'content/vocab/members.yml'),
    'members:\n  - name: lead\n    role: lead\n'
  );
  writeFileSync(join(root, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
  writeFileSync(join(root, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
  writeFileSync(join(root, 'content/vocab/entities.yml'), 'entities: []\n');
  writeFileSync(join(root, 'content/vocab/repos.yml'), 'repos: []\n');
  writeFileSync(
    join(root, 'content/tasks/2026/12/task_demo.md'),
    '---\nid: task_demo\ntype: task\ntitle: "Demo Task"\ncreated_at: 2026-12-07\nupdated_at: 2026-12-07\nstatus: ready\npriority: do\nowner: lead\narea: Core\niteration: 2026-W50\ndefinition_of_done:\n  - "done"\n---\n'
  );
  buildIndexes(root);
  return root;
}

describe('daily-plan.mjs', () => {
  let root;
  beforeEach(() => { root = setupRepo(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('adds, replaces, and checks off ## Plan items and logs where --snap entries', () => {
    const added = mutateDailyPlan(root, {
      member: 'lead',
      today: '2026-12-07',
      add: ['task_demo', 'Custom anchor'],
    });
    assert.equal(added.changed, true);

    const parsed1 = readDailyPlanAndLog(root, 'lead', '2026-12-07');
    assert.equal(parsed1.plan_items.length, 2);
    assert.equal(parsed1.plan_items[0].done, false);

    checkOffClosedTaskInDailyPlan(root, {
      member: 'lead',
      today: '2026-12-07',
      closedTaskId: 'task_demo',
      title: 'Demo Task',
    });

    const parsed2 = readDailyPlanAndLog(root, 'lead', '2026-12-07');
    assert.equal(parsed2.plan_items[0].done, true);
    assert.equal(parsed2.plan_items[1].done, false);

    const snap = appendWhereAmISnapLog(root, null, {
      member: 'lead',
      today: '2026-12-07',
      now: '2026-12-07T14:30:00+09:00',
      lang: 'en',
      cause: 'Cause',
      result: 'Result',
      repo: 'hey-mgmt',
    });
    assert.equal(snap.skippedDuplicate, false);
    assert.equal(snap.path, 'workspace/lead/logs/2026-12-07.md');
    const md = readFileSync(join(root, snap.path), 'utf8');
    assert.match(md, /- 14:30 — Cause → Result/);
  });

  it('deduplicates identical where --snap entries within dedupeMinutes', () => {
    const first = appendWhereAmISnapLog(root, null, {
      member: 'lead',
      today: '2026-12-07',
      now: '2026-12-07T14:30:00+09:00',
      summary: 'Repeated turn',
    });
    assert.equal(first.created, true);
    const dup = appendWhereAmISnapLog(root, null, {
      member: 'lead',
      today: '2026-12-07',
      now: '2026-12-07T14:32:00+09:00',
      summary: 'Repeated turn',
    });
    assert.equal(dup.skippedDuplicate, true);
  });
});
