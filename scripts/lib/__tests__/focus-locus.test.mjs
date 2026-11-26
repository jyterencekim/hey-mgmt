import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndexes } from '../indexer.mjs';
import { captureInboxItem } from '../inbox.mjs';
import { resolveFocusBreadth, validateMembersFocusConfig } from '../members.mjs';
import { hasFocusHistory, loadFocusEvents, reconcileLifecycleEvent } from '../focus-events.mjs';
import {
  buildWhereAmI,
  runFocusAscend,
  runFocusBridge,
  runFocusDive,
  runFocusFold,
  runFocusPark,
  runFocusSwap,
  runFocusUnfold,
} from '../focus-locus.mjs';

function setupFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-focus-test-'));
  mkdirSync(join(root, 'content/vocab'), { recursive: true });
  mkdirSync(join(root, 'content/goals'), { recursive: true });
  mkdirSync(join(root, 'content/initiatives'), { recursive: true });
  mkdirSync(join(root, 'content/tasks/2026/11'), { recursive: true });
  mkdirSync(join(root, 'workspace/alice/inbox/open'), { recursive: true });

  writeFileSync(
    join(root, 'content/vocab/members.yml'),
    [
      'focus_breadth_default: 2',
      'members:',
      '  - name: alice',
      '    role: engineer',
      '  - name: bob',
      '    role: engineer',
      '    focus_breadth: 3',
      '    focus_breadth_inbox: 1',
      '',
    ].join('\n')
  );
  writeFileSync(
    join(root, 'content/vocab/areas.yml'),
    'areas:\n  - name: Core\n    status: active\n  - name: Infra\n    status: active\n'
  );
  writeFileSync(join(root, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
  writeFileSync(join(root, 'content/vocab/entities.yml'), 'entities: []\n');

  writeFileSync(
    join(root, 'content/goals/goal_alpha.md'),
    '---\nid: goal_alpha\ntype: goal\ntitle: "Goal Alpha"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: alice\n---\n'
  );
  writeFileSync(
    join(root, 'content/initiatives/initiative_one.md'),
    '---\nid: initiative_one\ntype: initiative\ntitle: "Initiative One"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: alice\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: contributes_to\n    target: goal_alpha\n---\n'
  );
  writeFileSync(
    join(root, 'content/initiatives/initiative_two.md'),
    '---\nid: initiative_two\ntype: initiative\ntitle: "Initiative Two"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: alice\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: contributes_to\n    target: goal_alpha\n---\n'
  );
  writeFileSync(
    join(root, 'content/tasks/2026/11/task_a1.md'),
    '---\nid: task_a1\ntype: task\ntitle: "Task A1"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: doing\npriority: do\nowner: alice\narea: Core\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: child_of\n    target: initiative_one\n  - type: blocked_by\n    target: task_blocker\n---\n'
  );
  writeFileSync(
    join(root, 'content/tasks/2026/11/task_blocker.md'),
    '---\nid: task_blocker\ntype: task\ntitle: "Task Blocker"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: plan\nowner: bob\narea: Infra\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: child_of\n    target: initiative_two\n---\n'
  );
  writeFileSync(
    join(root, 'content/tasks/2026/11/task_b1.md'),
    '---\nid: task_b1\ntype: task\ntitle: "Task B1"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: plan\nowner: alice\narea: Infra\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: child_of\n    target: initiative_two\n---\n'
  );
  writeFileSync(
    join(root, 'content/tasks/2026/11/task_loose-overdue.md'),
    '---\nid: task_loose-overdue\ntype: task\ntitle: "Overdue Loose Task"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: routine\ndue_date: 2026-11-20\nowner: alice\narea: Core\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\n---\n'
  );

  buildIndexes(root);
  return root;
}

test('resolveFocusBreadth precedence & members validation', () => {
  const root = setupFixtureRepo();
  try {
    assert.equal(resolveFocusBreadth(root, 'alice', { plane: 'work' }), 2);
    assert.equal(resolveFocusBreadth(root, 'bob', { plane: 'work' }), 3);
    assert.equal(resolveFocusBreadth(root, 'bob', { plane: 'inbox' }), 1);
    assert.equal(resolveFocusBreadth(root, 'alice', { plane: 'work', cliBreadth: 4 }), 4);
    assert.throws(() => resolveFocusBreadth(root, 'alice', { cliBreadth: 99 }));

    const bad = validateMembersFocusConfig({
      focus_breadth_default: 0,
      members: [{ name: 'alice', focus_breadth: 12 }],
    });
    assert.equal(bad.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('read-only buildWhereAmI creates no focus files and bounds slots to B=2 with bubble-up', () => {
  const root = setupFixtureRepo();
  try {
    const view = buildWhereAmI(root, { member: 'alice', plane: 'work', today: '2026-11-26' });
    assert.equal(hasFocusHistory(root, 'alice'), false);
    assert.equal(view.breadth_limit, 2);
    assert.equal(view.active_slots.length, 2);
    assert.equal(view.drift.status, 'at_root');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('DFS dive, ascend, detour detection, and Pin-Until-Released swap/park', () => {
  const root = setupFixtureRepo();
  try {
    // Pin initiative_one into Slot 1
    runFocusSwap(root, { member: 'alice', plane: 'work', slot: 1, target: 'initiative_one' });
    const afterDive = runFocusDive(root, { member: 'alice', plane: 'work', target: 'initiative_one' }).view;
    assert.equal(afterDive.depth, 1);
    assert.equal(afterDive.traversal_spine[0].node_id, 'initiative_one');
    assert.equal(afterDive.drift.status, 'aligned');

    // Dive into task_a1 -> surfaces cross-owner blocker task_blocker
    const d2 = runFocusDive(root, { member: 'alice', plane: 'work', target: 'task_a1' }).view;
    assert.equal(d2.depth, 2);
    assert.ok(d2.active_slots.some((s) => s.id === 'task_blocker' && s.external_owner === 'bob'));

    // Dive into task_blocker (belongs to initiative_two) -> objective detour detected!
    const d3 = runFocusDive(root, { member: 'alice', plane: 'work', target: 'task_blocker' }).view;
    assert.equal(d3.drift.status, 'detour');
    assert.equal(d3.drift.origin_id, 'initiative_one');

    // Ascend back with resume hint
    const popped = runFocusAscend(root, { member: 'alice', plane: 'work', hint: 'checked bob blocker' }).view;
    assert.equal(popped.depth, 2);

    // Park task_a1 and verify it moves off active slots
    runFocusAscend(root, { member: 'alice', plane: 'work' });
    const parked = runFocusPark(root, { member: 'alice', plane: 'work', target: 'task_a1', hint: 'wait for bob' }).view;
    assert.ok(parked.folded_shelf.items.some((i) => i.id === 'task_a1' && i.parked));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('human-first non-destructive fold/unfold on inbox plane & bridge to work', () => {
  const root = setupFixtureRepo();
  try {
    const i1 = captureInboxItem({ repoRoot: root, workspace: 'alice', title: 'Msg 1', body: 'a' }).item;
    const i2 = captureInboxItem({ repoRoot: root, workspace: 'alice', title: 'Msg 2', body: 'b' }).item;
    const i3 = captureInboxItem({ repoRoot: root, workspace: 'alice', title: 'Msg 3', body: 'c' }).item;

    const folded = runFocusFold(root, {
      member: 'alice',
      plane: 'inbox',
      items: [i1.id, i2.id],
      title: 'Custom Inbox Bundle',
    });
    assert.ok(folded.fold_id.startsWith('fold_'));
    assert.equal(folded.view.active_slots.length, 2);
    assert.ok(folded.view.active_slots.some((s) => s.id === folded.fold_id && s.bubble_up.count === 2));

    // Unfold one item out -> bundle still has 1 item; unfold whole bundle -> 3 standalones (2 slots + 1 shelf)
    runFocusUnfold(root, { member: 'alice', plane: 'inbox', foldId: folded.fold_id, item: i1.id });
    const dissolved = runFocusUnfold(root, { member: 'alice', plane: 'inbox', foldId: folded.fold_id }).view;
    assert.equal(dissolved.active_slots.length, 2);
    assert.equal(dissolved.folded_shelf.count, 1);

    // Bridge to work plane
    const bridged = runFocusBridge(root, { member: 'alice', toPlane: 'work', fromPlane: 'inbox', target: 'task_a1' }).view;
    assert.equal(bridged.active_plane, 'work');
    assert.equal(bridged.traversal_spine[0].entered_via.rel, 'bridge');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('passive lifecycle reconciliation debounces observed_touch and records advance', () => {
  const root = setupFixtureRepo();
  try {
    // Before focus history exists, passive hook is a no-op
    const noop = reconcileLifecycleEvent(root, {
      member: 'alice',
      plane: 'work',
      itemId: 'task_a1',
      newStatus: 'doing',
    });
    assert.equal(noop.recorded, false);

    // Once alice starts using focus, passive hooks activate with 15-min debouncing
    runFocusDive(root, { member: 'alice', plane: 'work', target: 'initiative_one' });
    const t0 = new Date('2026-11-26T10:00:00Z');
    const first = reconcileLifecycleEvent(root, {
      member: 'alice',
      plane: 'work',
      itemId: 'task_a1',
      newStatus: 'doing',
      now: t0,
    });
    assert.equal(first.recorded, true);
    assert.equal(first.op, 'observed_touch');

    const debounced = reconcileLifecycleEvent(root, {
      member: 'alice',
      plane: 'work',
      itemId: 'task_a1',
      newStatus: 'doing',
      now: new Date('2026-11-26T10:05:00Z'),
    });
    assert.equal(debounced.recorded, false);

    const adv = reconcileLifecycleEvent(root, {
      member: 'alice',
      plane: 'work',
      itemId: 'task_a1',
      newStatus: 'done',
      now: new Date('2026-11-26T10:06:00Z'),
    });
    assert.equal(adv.recorded, true);
    assert.equal(adv.op, 'advance');
    assert.ok(loadFocusEvents(root, 'alice').length >= 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
