import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { queryItems, queryRelations, queryKnowledge, queryWeeklyRollup } from '../catalog-query.mjs';

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'hey-catalog-query-'));
  mkdirSync(join(dir, 'index'), { recursive: true });
  mkdirSync(join(dir, 'workspace/system/knowledge'), { recursive: true });

  const manifestEntries = [
    {
      id: 'goal_growth',
      type: 'goal',
      title: 'Grow Reliability',
      path: 'content/goals/goal_growth.md',
      created_at: '2026-12-01',
      updated_at: '2026-12-01',
      area: 'Infra',
      status: 'active',
      owner: 'lead',
      tags: [],
      entities: [],
      relations_out: [],
    },
    {
      id: 'goal_empty',
      type: 'goal',
      title: 'Placeholder Goal',
      path: 'content/goals/goal_empty.md',
      created_at: '2026-12-01',
      updated_at: '2026-12-01',
      area: 'Infra',
      status: 'active',
      owner: 'lead',
      tags: [],
      entities: [],
      relations_out: [],
    },
    {
      id: 'initiative_core',
      type: 'initiative',
      title: 'Core Initiative',
      path: 'content/initiatives/initiative_core.md',
      created_at: '2026-12-01',
      updated_at: '2026-12-10',
      area: 'Infra',
      status: 'active',
      owner: 'lead',
      tags: [],
      entities: [],
      relations_out: [{ type: 'contributes_to', target: 'goal_growth' }],
    },
    {
      id: 'initiative_unanchored',
      type: 'initiative',
      title: 'Unanchored Initiative',
      path: 'content/initiatives/initiative_unanchored.md',
      created_at: '2026-12-01',
      updated_at: '2026-12-10',
      area: 'Infra',
      status: 'active',
      owner: 'alice',
      tags: [],
      entities: [],
      relations_out: [],
    },
    {
      id: 'task_done-w51',
      type: 'task',
      title: 'Ship JSON Query',
      path: 'content/tasks/2026/12/task_done-w51.md',
      created_at: '2026-12-10',
      updated_at: '2026-12-16',
      area: 'Infra',
      status: 'done',
      priority: 'do',
      owner: 'lead',
      iteration: '2026-W51',
      tags: [],
      entities: [],
      relations_out: [{ type: 'child_of', target: 'initiative_core' }],
    },
    {
      id: 'task_overdue-open',
      type: 'task',
      title: 'Overdue Open Task',
      path: 'content/tasks/2026/12/task_overdue-open.md',
      created_at: '2026-12-01',
      updated_at: '2026-12-15',
      area: 'Infra',
      status: 'doing',
      priority: 'do',
      owner: 'lead',
      due_date: '2026-12-10',
      tags: [],
      entities: [],
      relations_out: [{ type: 'child_of', target: 'initiative_unanchored' }],
    },
    {
      id: 'task_blocked-noblock',
      type: 'task',
      title: 'Blocked Without Blocker',
      path: 'content/tasks/2026/12/task_blocked-noblock.md',
      created_at: '2026-12-10',
      updated_at: '2026-12-15',
      area: 'Infra',
      status: 'blocked',
      priority: 'plan',
      owner: null,
      tags: [],
      entities: [],
      relations_out: [],
    },
  ];

  writeFileSync(join(dir, 'index/manifest.jsonl'), manifestEntries.map((e) => JSON.stringify(e)).join('\n') + '\n');

  writeFileSync(join(dir, 'workspace/system/knowledge/2026-12.jsonl'), [
    JSON.stringify({
      id: 'kn_1',
      source: 'slack',
      object_id: 'msg_1',
      title: 'Core API migration note',
      summary: 'Core API discussion',
      date: '2026-12-15',
      changed_at: '2026-12-15T10:00:00Z',
      classification: 'match',
      status: 'linked',
      workspace_owner: 'lead',
      signature: 'sig_1',
    }),
    JSON.stringify({
      id: 'kn_2',
      source: 'drive',
      object_id: 'doc_2',
      title: 'Weekly onboarding report',
      summary: 'Onboarding numbers',
      date: '2026-12-10',
      changed_at: '2026-12-10T10:00:00Z',
      classification: 'observe',
      status: 'indexed',
      workspace_owner: 'alice',
      signature: 'sig_2',
    }),
  ].join('\n') + '\n');

  return dir;
}

test('queryItems filters by type, status, owner, unowned, contains, overdue, missingBlocker', () => {
  const dir = makeTempRepo();
  try {
    const overdue = queryItems(dir, { owners: ['lead'], overdue: true, today: '2026-12-16' });
    assert.deepEqual(overdue.map((i) => i.id), ['task_overdue-open']);

    const missingBlocker = queryItems(dir, { missingBlocker: true });
    assert.deepEqual(missingBlocker.map((i) => i.id), ['task_blocked-noblock']);

    const unowned = queryItems(dir, { types: ['task'], unowned: true });
    assert.deepEqual(unowned.map((i) => i.id), ['task_blocked-noblock']);

    const byText = queryItems(dir, { contains: 'JSON Query' });
    assert.deepEqual(byText.map((i) => i.id), ['task_done-w51']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queryRelations resolves outgoing and incoming edges', () => {
  const dir = makeTempRepo();
  try {
    const edges = queryRelations(dir, { dst: 'initiative_core', types: ['child_of'] });
    assert.equal(edges.length, 1);
    assert.equal(edges[0].src_id, 'task_done-w51');
    assert.equal(edges[0].dst_title, 'Core Initiative');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queryKnowledge filters entries and aggregates stats', () => {
  const dir = makeTempRepo();
  try {
    const coreApi = queryKnowledge(dir, { contains: 'core api', since: '2026-12-14' });
    assert.deepEqual(coreApi.map((e) => e.id), ['kn_1']);

    const stats = queryKnowledge(dir, { stats: true });
    assert.equal(stats.total, 2);
    assert.equal(stats.by_source.slack, 1);
    assert.equal(stats.by_source.drive, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('queryWeeklyRollup computes goal_rollup, unanchored_initiatives, no_initiative_tasks, placeholder_goals', () => {
  const dir = makeTempRepo();
  try {
    const rollup = queryWeeklyRollup(dir, { weeks: ['2026-W51'], since: '2026-12-09' });
    assert.equal(rollup.summary.moved, 3);
    assert.equal(rollup.summary.goal_anchored, 1);
    assert.equal(rollup.summary.unanchored_initiative, 1);
    assert.equal(rollup.summary.no_initiative, 1);
    assert.equal(rollup.goal_rollup[0].id, 'task_done-w51');
    assert.equal(rollup.unanchored_initiatives[0].id, 'initiative_unanchored');
    assert.equal(rollup.no_initiative_tasks[0].id, 'task_blocked-noblock');
    assert.deepEqual(rollup.placeholder_goals.map((g) => g.id), ['goal_empty']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
