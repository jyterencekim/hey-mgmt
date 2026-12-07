import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildIndexes, validateRepository } from '../indexer.mjs';
import { appendFocusEvent } from '../focus-events.mjs';
import {
  buildWeeklyQuestionsReport,
  curateQuestion,
  hasPromptPrivacyOptIn,
  listQuestions,
  logQuestion,
  promoteQuestion,
  resolveInternalHumanMembers,
  resolveTimeZone,
} from '../questions.mjs';

function setupFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-questions-test-'));
  mkdirSync(join(root, 'content/vocab'), { recursive: true });
  mkdirSync(join(root, 'content/goals'), { recursive: true });
  mkdirSync(join(root, 'content/initiatives'), { recursive: true });
  mkdirSync(join(root, 'content/tasks/2026/11'), { recursive: true });
  mkdirSync(join(root, 'workspace/lead'), { recursive: true });
  mkdirSync(join(root, 'workspace/member'), { recursive: true });
  mkdirSync(join(root, 'workspace/charlie'), { recursive: true });

  writeFileSync(
    join(root, 'content/vocab/members.yml'),
    [
      'members:',
      '  - name: lead',
      '    role: product-and-engineering-lead',
      '  - name: member',
      '    role: full-stack-engineer',
      '  - name: charlie',
      '    role: systems-engineer',
      '  - name: partner',
      '    role: external-advisor',
      '  - name: team',
      '    role: shared',
      '  - name: system',
      '    role: agent-runtime',
      '  - name: agent',
      '    role: automation',
      '',
    ].join('\n')
  );
  writeFileSync(
    join(root, 'content/vocab/areas.yml'),
    'areas:\n  - name: Core\n    status: active\n  - name: Team\n    status: active\n'
  );
  writeFileSync(join(root, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n  - Operations\n');
  writeFileSync(join(root, 'content/vocab/entities.yml'), 'entities: []\n');
  writeFileSync(join(root, 'content/vocab/repos.yml'), 'repos: []\n');

  writeFileSync(
    join(root, 'workspace/charlie/profile.md'),
    [
      '# Charlie',
      '',
      '## Prompt Privacy',
      '',
      "Charlie's prompts and conversational follow-ups are **private by default; sharing is opt-in**.",
      '',
    ].join('\n')
  );

  writeFileSync(
    join(root, 'content/goals/goal_reliability.md'),
    '---\nid: goal_reliability\ntype: goal\ntitle: "Core Reliability Goal"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: lead\n---\n'
  );
  writeFileSync(
    join(root, 'content/initiatives/initiative_recon.md'),
    '---\nid: initiative_recon\ntype: initiative\ntitle: "Ledger Reconciliation Initiative"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\nstatus: active\nowner: member\nx_initiative_kind: ops\ndefinition_of_done:\n  - "live"\nrelations:\n  - type: contributes_to\n    target: goal_reliability\n---\n'
  );
  writeFileSync(
    join(root, 'content/tasks/2026/11/task_ledger-recon.md'),
    '---\nid: task_ledger-recon\ntype: task\ntitle: "Reconcile daily ledger deltas"\ncreated_at: 2026-11-20\nupdated_at: 2026-11-25\nstatus: doing\npriority: do\nowner: member\narea: Core\niteration: 2026-W48\ndefinition_of_done:\n  - "reconciled"\nrelations:\n  - type: child_of\n    target: initiative_recon\n---\n'
  );

  buildIndexes(root);
  return root;
}

test('resolves internal human members dynamically and respects TZ from .env', () => {
  const root = setupFixtureRepo();
  try {
    assert.deepEqual(resolveInternalHumanMembers(root), ['lead', 'member', 'charlie']);

    writeFileSync(join(root, '.env'), 'MEMBER=member\nTZ=America/New_York\n', 'utf8');
    const prevHeyTz = process.env.HEY_TZ;
    const prevTz = process.env.TZ;
    delete process.env.HEY_TZ;
    delete process.env.TZ;
    try {
      assert.equal(resolveTimeZone(root), 'America/New_York');
    } finally {
      if (prevHeyTz !== undefined) process.env.HEY_TZ = prevHeyTz;
      if (prevTz !== undefined) process.env.TZ = prevTz;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('logs question with auto-inferred focus locus, deduplicates within 24h, and curates', () => {
  const root = setupFixtureRepo();
  try {
    appendFocusEvent(root, 'member', {
      ts: '2026-11-26T10:00:00+09:00',
      op: 'dive',
      plane: 'work',
      target: 'task_ledger-recon',
    });

    const logged = logQuestion(root, {
      member: 'member',
      question: 'Why are we only storing answers and tasks when human questions are the scarce upstream signal?',
      background: 'While designing weekly rituals in hey-mgmt, noticed agents make answers cheap while question origins disappear.',
      kind: 'premise',
      origin: 'Agent answer abundance vs human inquiry scarcity',
      source: 'agent-passive',
      ts: '2026-11-27T01:35:20+09:00',
    });

    assert.equal(logged.deduped, false);
    assert.equal(logged.question.locus, 'task_ledger-recon');
    assert.equal(logged.question.asked_date, '2026-11-27');
    assert.equal(logged.question.status, 'open');

    const dup = logQuestion(root, {
      member: 'member',
      question: '  why are we only storing answers and tasks when human questions are the scarce upstream signal? ',
      background: 'Same question repeated in session.',
      ts: '2026-11-27T02:00:00+09:00',
    });
    assert.equal(dup.deduped, true);
    assert.equal(dup.question.id, logged.question.id);

    const curated = curateQuestion(root, {
      id: logged.question.id,
      starred: true,
      outcome: 'Built upstream-questions skill, CLI, and weekly report summary.',
    });
    assert.equal(curated.question.starred, true);
    assert.equal(curated.question.status, 'answered');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('enforces #prompt-privacy opt-in boundary mechanically unless --consent is passed', () => {
  const root = setupFixtureRepo();
  try {
    assert.equal(hasPromptPrivacyOptIn(root, 'charlie'), true);
    assert.equal(hasPromptPrivacyOptIn(root, 'member'), false);

    assert.throws(
      () =>
        logQuestion(root, {
          member: 'charlie',
          question: 'Does the 4% loss budget hold under correlated tail regime?',
          background: 'Checking structural risk calibration.',
          source: 'agent-passive',
        }),
      /Prompt Privacy/i
    );

    assert.equal(listQuestions(root, { member: 'charlie' }).length, 0);

    const allowed = logQuestion(root, {
      member: 'charlie',
      question: 'Does the 4% loss budget hold under correlated tail regime?',
      background: 'Explicitly shared for weekly risk discussion.',
      consent: true,
    });
    assert.equal(allowed.question.consent, true);
    assert.equal(listQuestions(root, { member: 'charlie' }).length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('promotes question to task/note with area and passes repository validation cleanly', () => {
  const root = setupFixtureRepo();
  try {
    const { question } = logQuestion(root, {
      member: 'lead',
      question: 'Can organic yield sustain the target floor without partner subsidy?',
      background: 'Reviewing product sustainability ahead of partner terms renewal.',
      kind: 'tradeoff',
      locus: 'initiative_recon',
      ts: '2026-11-26T15:00:00+09:00',
    });

    assert.throws(() => promoteQuestion(root, { id: question.id, type: 'goal' }), /human-set/i);

    const promoted = promoteQuestion(root, {
      id: question.id,
      type: 'task',
      title: 'Model organic yield floor without subsidy',
      extraFields: { area: 'Core', priority: 'do' },
    });

    assert.equal(promoted.question.status, 'promoted');
    assert.ok(promoted.question.led_to.includes(promoted.artifact.id));

    const { report } = validateRepository(root);
    const errors = report.issues.filter((i) => i.level === 'error');
    assert.deepEqual(errors, []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('builds deterministic weekly questions report with starred ordering and goal/initiative lineage', () => {
  const root = setupFixtureRepo();
  try {
    logQuestion(root, {
      member: 'member',
      question: 'Are we reconciling pending inflows before alerting?',
      background: 'Investigating false warning on daily reconciliation.',
      kind: 'why',
      locus: 'task_ledger-recon',
      ts: '2026-11-24T11:00:00+09:00',
    });

    const q2 = logQuestion(root, {
      member: 'lead',
      question: 'Which unanchored engineering streams actually gate Q4 partner conversion?',
      background: 'Preparing Wednesday goal-anchored review.',
      kind: 'priority',
      starred: true,
      ts: '2026-11-25T09:30:00+09:00',
    });

    // Outside window — excluded
    logQuestion(root, {
      member: 'member',
      question: 'Old October question?',
      background: 'Historical check.',
      ts: '2026-10-10T10:00:00+09:00',
    });

    const report = buildWeeklyQuestionsReport(root, {
      since: '2026-11-20',
      until: '2026-11-27',
      today: '2026-11-27',
    });

    assert.equal(report.counts.total, 2);
    assert.equal(report.counts.starred, 1);
    assert.equal(report.rows[0].id, q2.question.id);
    assert.equal(report.rows[1].locus_detail.initiative_id, 'initiative_recon');
    assert.equal(report.rows[1].locus_detail.goal_id, 'goal_reliability');
    assert.deepEqual(report.privacy_opt_in_members, ['charlie']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('auto-locus skips completed/empty focus containers, ambiguous or stale doing tasks, and --off-spine questions', () => {
  const root = setupFixtureRepo();
  try {
    // 1. offSpine=true skips auto-locus even when focus spine is active
    appendFocusEvent(root, 'member', {
      ts: '2026-11-26T10:00:00+09:00',
      op: 'dive',
      plane: 'work',
      target: 'task_ledger-recon',
    });
    const qOff = logQuestion(root, {
      member: 'member',
      question: 'Should we change the daily log format?',
      background: 'Side meta discussion outside the active reconciliation task.',
      offSpine: true,
      ts: '2026-11-26T11:00:00+09:00',
    });
    assert.equal(qOff.question.locus, null);

    // 2. Empty/completed container focus never binds to dead initiative_empty (auto-switches to live goal_reliability)
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_ledger-recon.md'),
      '---\nid: task_ledger-recon\ntype: task\ntitle: "Reconcile daily ledger deltas"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-10\nstatus: doing\npriority: do\nowner: member\narea: Core\niteration: 2026-W46\ndefinition_of_done:\n  - "reconciled"\nrelations:\n  - type: child_of\n    target: initiative_recon\n---\n'
    );
    writeFileSync(
      join(root, 'content/initiatives/initiative_empty.md'),
      '---\nid: initiative_empty\ntype: initiative\ntitle: "Empty Initiative"\ncreated_at: 2026-11-01\nupdated_at: 2026-11-20\nstatus: active\nowner: member\nx_initiative_kind: ops\ndefinition_of_done:\n  - "done"\n---\n'
    );
    buildIndexes(root);
    appendFocusEvent(root, 'member', {
      ts: '2026-11-26T12:00:00+09:00',
      op: 'ascend',
      plane: 'work',
      to_root: true,
    });
    appendFocusEvent(root, 'member', {
      ts: '2026-11-26T12:01:00+09:00',
      op: 'dive',
      plane: 'work',
      target: 'initiative_empty',
    });

    const qAutoSwitched = logQuestion(root, {
      member: 'member',
      question: 'Why did empty initiative switch to goal?',
      background: 'Verifying dead container never receives question locus.',
      ts: '2026-12-01T11:55:00+09:00',
    });
    assert.notEqual(qAutoSwitched.question.locus, 'initiative_empty');
    assert.equal(qAutoSwitched.question.locus, 'initiative_recon');

    // 3. When at root (no live spine), stale (>7d) doing task yields locus: null
    appendFocusEvent(root, 'member', {
      ts: '2026-12-01T11:59:00+09:00',
      op: 'ascend',
      plane: 'work',
      to_root: true,
    });

    const qStale = logQuestion(root, {
      member: 'member',
      question: 'Why did stale doing task stay open?',
      background: 'Checking stale doing fallback behavior on 2026-12-01.',
      ts: '2026-12-01T12:00:00+09:00',
    });
    assert.equal(qStale.question.locus, null);

    // 4. Fresh single doing task (<=7 days) binds cleanly when focus is at root
    const qFresh = logQuestion(root, {
      member: 'member',
      question: 'How should we verify daily ledger deltas?',
      background: 'Checking fresh doing task fallback within 7 days.',
      ts: '2026-11-15T12:00:00+09:00',
    });
    assert.equal(qFresh.question.locus, 'task_ledger-recon');

    // 5. Multiple fresh doing tasks (ambiguous) yields locus: null
    writeFileSync(
      join(root, 'content/tasks/2026/11/task_other-doing.md'),
      '---\nid: task_other-doing\ntype: task\ntitle: "Other Doing Task"\ncreated_at: 2026-11-12\nupdated_at: 2026-11-14\nstatus: doing\npriority: plan\nowner: member\narea: Core\niteration: 2026-W47\ndefinition_of_done:\n  - "done"\n---\n'
    );
    buildIndexes(root);
    const qAmbiguous = logQuestion(root, {
      member: 'member',
      question: 'Which of two parallel doing tasks owns this?',
      background: 'Two fresh doing tasks exist with no active focus spine.',
      ts: '2026-11-15T13:00:00+09:00',
    });
    assert.equal(qAmbiguous.question.locus, null);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
