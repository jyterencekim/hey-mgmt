import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndexes } from '../indexer.mjs';
import {
  buildDailyDigest,
  buildTaskBrief,
  buildTaskHealth,
  DIGEST_END,
  DIGEST_START,
  formatDailyDigest,
  formatTaskBrief,
  recordDailyDigest,
} from '../task-brief.mjs';

function setupRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-task-brief-'));
  mkdirSync(join(root, 'content/vocab'), { recursive: true });
  mkdirSync(join(root, 'content/tasks/2026/12'), { recursive: true });
  mkdirSync(join(root, 'workspace/lead/inbox/open'), { recursive: true });
  mkdirSync(join(root, 'workspace/lead/logs'), { recursive: true });
  mkdirSync(join(root, 'workspace/system/inbox/open'), { recursive: true });

  writeFileSync(
    join(root, 'content/vocab/members.yml'),
    [
      'aliases:',
      '  system: system',
      '  operator: lead',
      'members:',
      '  - name: lead',
      '    role: engineer',
      '  - name: system',
      '    role: agent-runtime',
      '    kind: system',
      '',
    ].join('\n')
  );
  writeFileSync(join(root, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
  writeFileSync(join(root, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
  writeFileSync(join(root, 'content/vocab/entities.yml'), 'entities: []\n');
  writeFileSync(join(root, 'content/vocab/repos.yml'), 'repos: []\n');
  return root;
}

function writeTask(root, id, fm) {
  const lines = [
    '---',
    `id: ${id}`,
    'type: task',
    `title: "${fm.title ?? id}"`,
    `created_at: ${fm.created_at ?? '2026-12-01'}`,
    `updated_at: ${fm.updated_at ?? '2026-12-01'}`,
    `status: ${fm.status ?? 'ready'}`,
    `priority: ${fm.priority ?? 'plan'}`,
    `owner: ${fm.owner ?? 'lead'}`,
    'area: Core',
    ...(fm.due_date ? [`due_date: ${fm.due_date}`] : []),
    `iteration: ${fm.iteration ?? '2026-W50'}`,
    'definition_of_done:',
    '  - "done"',
    ...(fm.relations ? ['relations:', ...fm.relations.flatMap((r) => [`  - type: ${r.type}`, `    target: ${r.target}`])] : []),
    '---',
    '',
  ];
  writeFileSync(join(root, `content/tasks/2026/12/${id}.md`), lines.join('\n'));
}

describe('task-brief.mjs (v3 Pull Brief)', () => {
  let root;
  beforeEach(() => { root = setupRepo(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('builds 4-section Pull Brief with 3d+ scope-cut, critical chain alert, Next 3, and INV-4 routine guard', () => {
    writeTask(root, 'task_doing-old', {
      title: 'Old doing task',
      status: 'doing',
      priority: 'do',
      updated_at: '2026-12-01',
    });
    writeTask(root, 'task_doing-new', {
      title: 'Fresh doing task',
      status: 'doing',
      priority: 'plan',
      updated_at: '2026-12-07',
    });
    writeTask(root, 'task_chain-head', {
      title: 'Chain head task',
      status: 'ready',
      priority: 'do',
      relations: [{ type: 'blocks', target: 'task_chain-tail' }],
    });
    writeTask(root, 'task_chain-tail', {
      title: 'Chain tail anchor',
      status: 'blocked',
      priority: 'do',
      due_date: '2026-12-08',
    });
    writeTask(root, 'task_routine-due', {
      title: 'Routine daily check',
      status: 'ready',
      priority: 'routine',
      due_date: '2026-12-07',
    });
    writeTask(root, 'task_next-plan', {
      title: 'Next plan task',
      status: 'ready',
      priority: 'plan',
    });

    buildIndexes(root);

    const brief = buildTaskBrief(root, { member: 'lead', today: '2026-12-07' });
    assert.equal(brief.now.tasks.length, 2);
    const scopeCut = brief.now.tasks.filter((t) => t.appetite_check);
    assert.equal(scopeCut.length, 1);
    assert.equal(scopeCut[0].id, 'task_doing-old');
    assert.ok(brief.must_pull.heads.some((m) => m.id === 'task_chain-head'));
    assert.equal(brief.must_pull.heads[0].id, 'task_chain-head');
    assert.ok(brief.next.tasks.some((n) => n.id === 'task_next-plan'));
    const routineHead = brief.must_pull.heads.find((m) => m.id === 'task_routine-due');
    assert.equal(routineHead?.chain_alert?.routine_anchor, true);

    const rendered = formatTaskBrief(brief);
    assert.match(rendered, /Now \(2\/2\)/);
    assert.match(rendered, /Scope-Cut check/);
    assert.match(rendered, /Must-Pull \/ Risk/);
    assert.match(rendered, /Next/);
    assert.match(rendered, /Inbox/);

    const health = buildTaskHealth(root, { member: 'lead', today: '2026-12-07' });
    assert.equal(health.wip_cap, 2);
    assert.equal(health.rows[0].over_wip, 0);
  });

  it('records and refreshes daily digest markers idempotently', () => {
    writeTask(root, 'task_one', { title: 'One', status: 'doing', updated_at: '2026-12-07' });
    buildIndexes(root);

    const digest = buildDailyDigest(root, { member: 'lead', today: '2026-12-07' });
    const md = formatDailyDigest(digest);
    assert.match(md, /Daily Digest/);

    const first = recordDailyDigest(root, digest);
    const content1 = readFileSync(join(root, first.log_path), 'utf8');
    assert.ok(content1.includes(DIGEST_START));
    assert.ok(content1.includes(DIGEST_END));

    recordDailyDigest(root, digest);
    const content2 = readFileSync(join(root, first.log_path), 'utf8');
    assert.equal(content2.split(DIGEST_START).length - 1, 1);
  });
});
