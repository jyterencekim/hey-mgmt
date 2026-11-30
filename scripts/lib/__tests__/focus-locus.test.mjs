import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndexes, loadManifest } from '../indexer.mjs';
import { captureInboxItem } from '../inbox.mjs';
import { resolveFocusBreadth, setMemberFocusBreadth, validateMembersFocusConfig } from '../members.mjs';
import { hasFocusHistory, loadFocusEvents, reconcileLifecycleEvent } from '../focus-events.mjs';
import { buildPlaneCandidates, reduceFoldDefinitions, suggestFolds } from '../focus-fold.mjs';
import { buildLoopBrief } from '../loop-control.mjs';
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
    'areas:\n  - name: Core\n    status: active\n  - name: Infra\n    status: active\n  - name: Ops\n    status: active\n'
  );
  writeFileSync(join(root, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
  writeFileSync(join(root, 'content/vocab/entities.yml'), 'entities:\n  - canonical: WidgetCore\n    type: module\n');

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

    const updated = setMemberFocusBreadth(root, 'alice', { work: 3, inbox: 1 });
    assert.equal(updated.work, 3);
    assert.equal(updated.inbox, 1);
    assert.equal(resolveFocusBreadth(root, 'alice', { plane: 'work' }), 3);
    assert.equal(resolveFocusBreadth(root, 'alice', { plane: 'inbox' }), 1);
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

test('G1/G2/G4: leaf focus landmarks, cycle guard, outer-frame alerts, parallel slots, and ascend --to root', () => {
  const root = setupFixtureRepo();
  try {
    // Add an independent initiative so root has >= 3 candidates: goal_alpha, initiative_three, task_loose-overdue
    writeFileSync(
      join(root, 'content/initiatives/initiative_three.md'),
      '---\nid: initiative_three\ntype: initiative\ntitle: "Initiative Three"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: alice\ndefinition_of_done:\n  - "done"\n---\n'
    );
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_c1.md'),
      '---\nid: task_c1\ntype: task\ntitle: "Task C1"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: plan\nowner: alice\narea: Core\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: child_of\n    target: initiative_three\n---\n'
    );
    buildIndexes(root);

    // Pin goal_alpha into Slot 1 and initiative_three into Slot 2 so task_loose-overdue sits on Folded Shelf
    runFocusSwap(root, { member: 'alice', plane: 'work', slot: 1, target: 'goal_alpha' });
    runFocusSwap(root, { member: 'alice', plane: 'work', slot: 2, target: 'initiative_three' });
    const d1 = runFocusDive(root, { member: 'alice', plane: 'work', target: 'goal_alpha' }).view;
    // G2: Root Slot 2 remains visible as parallel_slots and overdue loose task remains in outer_frame alerts
    assert.ok(d1.parallel_slots.some((s) => s.id === 'initiative_three'));
    assert.ok(d1.preemption_alerts.some((a) => a.id === 'task_loose-overdue' && a.scope === 'outer_frame'));

    // Dive into initiative_one -> task_a1 -> task_blocker (leaf)
    runFocusDive(root, { member: 'alice', plane: 'work', target: 'initiative_one' });
    const d2 = runFocusDive(root, { member: 'alice', plane: 'work', target: 'task_a1' }).view;
    assert.equal(d2.traversal_spine[2].entered_via.rel, 'child_of');

    // Dive into task_blocker (leaf with 0 open children) -> G1 focused_leaf prevents Desert Fog
    const d3 = runFocusDive(root, { member: 'alice', plane: 'work', target: 'task_blocker' }).view;
    assert.equal(d3.traversal_spine[3].entered_via.rel, 'blocked_by');
    assert.equal(d3.drift.status, 'detour');
    assert.equal(d3.drift.detour_hops, 1);
    assert.equal(d3.focused_leaf?.id, 'task_blocker');
    assert.ok(d3.focused_leaf?.context_refs?.some((r) => r.id === 'initiative_two'));

    // G1: Cycle guard — diving back into task_a1 unwinds instead of duplicating
    const cycle = runFocusDive(root, { member: 'alice', plane: 'work', target: 'task_a1' }).view;
    assert.equal(cycle.depth, 3);

    // G1: Ascend --to root unwinds all levels at once
    const unwound = runFocusAscend(root, { member: 'alice', plane: 'work', to: 'root', hint: 'back to root' }).view;
    assert.equal(unwound.depth, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('G3/G5/G6/G7: inbox bubble-up, non-destructive bridge, staleness, transitive subtasks, suggestFolds, and loop brief', () => {
  const root = setupFixtureRepo();
  try {
    // G6: Add a subtask under task_a1 without direct initiative link + standalone tasks
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_a1-sub.md'),
      '---\nid: task_a1-sub\ntype: task\ntitle: "Subtask A1"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: do\nowner: alice\narea: Core\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\nrelations:\n  - type: child_of\n    target: task_a1\n---\n'
    );
    mkdirSync(join(root, 'content/notes'), { recursive: true });
    writeFileSync(
      join(root, 'content/notes/note_shared.md'),
      '---\nid: note_shared\ntype: note\ntitle: "Shared Spec"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: alice\n---\n'
    );
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_s1.md'),
      '---\nid: task_s1\ntype: task\ntitle: "Standalone 1"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: plan\nowner: alice\narea: Infra\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\ntags: [Engineering]\nrelations:\n  - type: mentions\n    target: note_shared\n---\n'
    );
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_s2.md'),
      '---\nid: task_s2\ntype: task\ntitle: "Standalone 2"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: ready\npriority: plan\nowner: alice\narea: Ops\niteration: 2026-W48\ndefinition_of_done:\n  - "done"\ntags: [Engineering]\nrelations:\n  - type: mentions\n    target: note_shared\n---\n'
    );
    buildIndexes(root);

    // G6: Subtask rolls up under task_a1 inside initiative_one instead of leaking to Unassigned
    const rootWork = buildWhereAmI(root, { member: 'alice', plane: 'work', today: '2026-11-26' });
    const goalAlpha = [...rootWork.active_slots, ...rootWork.folded_shelf.items].find((c) => c.id === 'goal_alpha');
    const initOne = goalAlpha?.children?.find((c) => c.id === 'initiative_one');
    assert.ok(initOne);
    assert.ok(initOne.children.some((c) => c.id === 'task_a1' && c.has_subtasks && c.children.some((s) => s.id === 'task_a1-sub')));

    // G6: suggestFolds ignores generic Engineering tag and surfaces shared relation=note_shared
    const sugg = suggestFolds({
      member: 'alice',
      plane: 'work',
      manifest: loadManifest(root),
      openInbox: [],
      foldState: reduceFoldDefinitions([]),
    });
    assert.ok(sugg.some((s) => s.clues.some((c) => c.includes('relation=note_shared'))));
    assert.ok(!sugg.some((s) => s.clues.some((c) => c === 'shared tag=Engineering')));

    // G3: Inbox direct member-send + x_task_ref overdue task bubbles up ahead of self capture
    captureInboxItem({ repoRoot: root, workspace: 'alice', title: 'Passive note', body: 'x' });
    captureInboxItem({
      repoRoot: root,
      workspace: 'alice',
      title: 'Urgent linked task ping',
      body: 'please check',
      metadata: { x_kind: 'member-send', x_from: 'bob', x_task_ref: 'task_loose-overdue' },
    });
    const inboxView = buildWhereAmI(root, { member: 'alice', plane: 'inbox', today: '2026-11-26' });
    assert.equal(inboxView.active_slots[0].title, 'Urgent linked task ping');
    assert.equal(inboxView.active_slots[0].bubble_up.overdue_count, 1);

    // G3: Non-destructive bridge preserves existing work spine and restores it on ascend
    runFocusDive(root, { member: 'alice', plane: 'work', target: 'initiative_one' });
    runFocusBridge(root, { member: 'alice', toPlane: 'work', fromPlane: 'inbox', target: 'task_a1' });
    const bridgedWork = buildWhereAmI(root, { member: 'alice', plane: 'work' });
    assert.equal(bridgedWork.depth, 2);
    const afterAscend = runFocusAscend(root, { member: 'alice', plane: 'work' }).view;
    assert.equal(afterAscend.depth, 1);
    assert.equal(afterAscend.traversal_spine[0].node_id, 'initiative_one');

    // G5: Staleness check when evaluated 48h later
    const staleCheck = buildWhereAmI(root, {
      member: 'alice',
      plane: 'work',
      now: new Date(Date.now() + 48 * 3_600_000).toISOString(),
    });
    assert.equal(staleCheck.staleness.is_stale, true);

    // G7: loop brief includes focus_locus
    const brief = buildLoopBrief(root, { member: 'alice', today: '2026-11-26' });
    assert.ok(brief.focus_locus);
    assert.equal(brief.focus_locus.breadth_limit, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
