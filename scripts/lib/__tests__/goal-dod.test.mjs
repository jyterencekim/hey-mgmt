import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateArtifacts } from '../validate.mjs';
import { normalizeGoalOutcome, flattenGoalOutcomeText } from '../goal-dod.mjs';
import { buildIndexes } from '../indexer.mjs';

function makeGoal(frontmatter) {
  return {
    id: frontmatter.id ?? 'goal_test-goal',
    type: 'goal',
    title: frontmatter.title ?? 'Test Goal',
    relativePath: `goals/${frontmatter.id ?? 'goal_test-goal'}.md`,
    frontmatter: {
      id: 'goal_test-goal',
      type: 'goal',
      title: 'Test Goal',
      created_at: '2026-11-01',
      updated_at: '2026-11-01',
      status: 'active',
      owner: 'lead',
      ...frontmatter,
    },
    relationsOut: [],
    linksOut: [],
    body: 'Goal rationale body text.',
    hashes: { content_hash: 'hash' },
  };
}

const vocab = {
  tags: { tags: ['Ops', 'Product'] },
  entities: { entities: [] },
  members: { members: [{ name: 'lead' }, { name: 'alice' }] },
  areas: { areas: [{ name: 'Core' }] },
  repos: { repos: [] },
};

describe('goal polymorphic definition_of_done validation', () => {
  it('accepts legacy string[] shorthand and legacy top-level target/metric/current', () => {
    const goal = makeGoal({
      target: '2+ deals',
      metric: 'Secured deals, count',
      current: 1,
      target_date: '2026-12-31',
      definition_of_done: ['2+ partners secured'],
    });
    const report = validateArtifacts([goal], {}, vocab);
    assert.equal(report.ok, true);
    assert.equal(report.issues.length, 0);
  });

  it('accepts mixed qualitative and quantitative DoD items (numeric, between, trend_up, TBD target)', () => {
    const goal = makeGoal({
      definition_of_done: [
        'Plain string qualitative criterion',
        {
          id: 'risk-limits',
          kind: 'qualitative',
          criterion: 'Every live position has a risk limit and is monitored.',
          verification: 'Quarterly owner sign-off',
          status: 'met',
          verified_by: 'lead',
          verified_at: '2026-12-01',
          evidence: ['note_evidence-doc'],
        },
        {
          id: 'alert-sla',
          kind: 'quantitative',
          criterion: 'Alert latency within N minutes',
          metric: 'Alert latency',
          operator: '<=',
          target: null,
          unit: 'minutes',
        },
        {
          id: 'apy-band',
          kind: 'quantitative',
          criterion: 'Net APY stays in target band',
          metric: 'Net APY',
          operator: 'between',
          target: [3, 5],
          unit: '%',
          window: '30d rolling',
          meter: 'monitoring.net_apy',
        },
        {
          id: 'tvl-trend',
          kind: 'quantitative',
          criterion: 'Grow TVL over time',
          metric: 'TVL',
          operator: 'trend_up',
          unit: 'USD',
          meter: 'auditor.tvl_usd',
        },
        {
          id: 'partner-deals',
          kind: 'quantitative',
          criterion: '2+ partner deals signed',
          metric: 'Signed partners',
          operator: '>=',
          target: 2,
          unit: 'count',
          current: 1,
          status: 'in_progress',
        },
      ],
    });
    const evidenceNote = {
      id: 'note_evidence-doc',
      type: 'note',
      title: 'Evidence Note',
      relativePath: 'notes/note_evidence-doc.md',
      frontmatter: {
        id: 'note_evidence-doc',
        type: 'note',
        title: 'Evidence Note',
        created_at: '2026-12-01',
        updated_at: '2026-12-01',
        status: 'active',
        owner: 'lead',
      },
      relationsOut: [],
      linksOut: [],
      body: 'Evidence content.',
      hashes: { content_hash: 'note-hash' },
    };

    const report = validateArtifacts([goal, evidenceNote], {}, vocab);
    assert.equal(report.ok, true);
    assert.equal(report.issues.length, 0);
  });

  it('rejects malformed structured DoD items and live-meter current commits', () => {
    const goal = makeGoal({
      target_date: 'not-a-date',
      definition_of_done: [
        {
          id: 'dup',
          kind: 'invalid_kind',
          criterion: '',
        },
        {
          id: 'dup',
          kind: 'qualitative',
          criterion: 'Qualitative item with quant field',
          metric: 'Should fail',
        },
        {
          id: 'bad-trend',
          kind: 'quantitative',
          criterion: 'Trend with target',
          metric: 'TVL',
          operator: 'trend_up',
          target: 100,
        },
        {
          id: 'bad-between',
          kind: 'quantitative',
          criterion: 'Inverted band',
          metric: 'APY',
          operator: 'between',
          target: [10, 5],
        },
        {
          id: 'live-plus-current',
          kind: 'quantitative',
          criterion: 'Live meter with committed current',
          metric: 'TVL',
          operator: '>=',
          target: 1000,
          unit: 'USD',
          meter: 'auditor.tvl_usd',
          current: 500,
        },
      ],
    });

    const report = validateArtifacts([goal], {}, vocab);
    assert.equal(report.ok, false);
    const msgs = report.issues.map((i) => i.message);
    assert.ok(msgs.some((m) => m.includes('target_date must be YYYY-MM-DD')));
    assert.ok(msgs.some((m) => m.includes('kind must be one of')));
    assert.ok(msgs.some((m) => m.includes('criterion must be a non-empty string')));
    assert.ok(msgs.some((m) => m.includes("duplicate definition_of_done id 'dup'")));
    assert.ok(msgs.some((m) => m.includes("qualitative definition_of_done[1] must not set 'metric'")));
    assert.ok(msgs.some((m) => m.includes('trend_up/trend_down operator must not specify a numeric target')));
    assert.ok(msgs.some((m) => m.includes("target for 'between' must be [min, max]")));
    assert.ok(msgs.some((m) => m.includes("with live meter 'auditor.tvl_usd' must not commit 'current'")));
  });

  it('keeps task and initiative definition_of_done strictly string[]', () => {
    const task = {
      id: 'task_strict-dod',
      type: 'task',
      title: 'Strict DoD Task',
      relativePath: 'tasks/task_strict-dod.md',
      frontmatter: {
        id: 'task_strict-dod',
        type: 'task',
        title: 'Strict DoD Task',
        created_at: '2026-12-01',
        updated_at: '2026-12-01',
        status: 'ready',
        owner: 'lead',
        priority: 'do',
        iteration: '2026-W50',
        definition_of_done: [{ kind: 'qualitative', criterion: 'Not allowed on task' }],
      },
      relationsOut: [],
      linksOut: [],
      body: 'Task body.',
      hashes: { content_hash: 't-hash' },
    };
    const report = validateArtifacts([task], {}, vocab);
    assert.equal(report.ok, false);
    assert.ok(report.issues.some((i) => i.message.includes('definition_of_done must be an array of non-empty strings')));
  });

  it('emits warnings (not errors) for met/waived without provenance, unknown verifier, missing evidence ref, or hit with unmet items', () => {
    const goal = makeGoal({
      status: 'hit',
      definition_of_done: [
        {
          id: 'met-no-proof',
          kind: 'qualitative',
          criterion: 'Claimed met without proof',
          status: 'met',
          verified_by: 'ghost',
          evidence: ['note_missing-ref'],
        },
        {
          id: 'still-open',
          kind: 'qualitative',
          criterion: 'Still open',
          status: 'open',
        },
      ],
    });

    const report = validateArtifacts([goal], {}, vocab);
    assert.equal(report.ok, true);
    const warnings = report.issues.filter((i) => i.level === 'warning').map((i) => i.message);
    assert.ok(warnings.some((m) => m.includes("verified_by 'ghost' not in members registry")));
    assert.ok(warnings.some((m) => m.includes('evidence artifact not found: note_missing-ref')));
    assert.ok(warnings.some((m) => m.includes('should specify verified_at')));
    assert.ok(warnings.some((m) => m.includes("goal status is 'hit' but definition_of_done still has unmet item(s)")));
  });
});

describe('normalizeGoalOutcome and indexer projection', () => {
  it('normalizes string shorthand and structured items consistently', () => {
    const outcome = normalizeGoalOutcome({
      target: 'Headline target',
      metric: 'Headline metric',
      target_date: '2026-12-31T00:00:00Z',
      definition_of_done: [
        'Plain check',
        {
          id: 'q1',
          kind: 'quantitative',
          criterion: 'APY >= 3%',
          metric: 'APY',
          operator: '>=',
          target: 3,
          unit: '%',
        },
      ],
    });
    assert.equal(outcome.target_date, '2026-12-31');
    assert.equal(outcome.definition_of_done.length, 2);
    assert.deepEqual(outcome.definition_of_done[0], {
      id: null,
      kind: 'qualitative',
      criterion: 'Plain check',
      status: 'open',
      verification: null,
      verified_by: null,
      verified_at: null,
      evidence: [],
    });
    assert.equal(outcome.definition_of_done[1].kind, 'quantitative');
    assert.equal(outcome.definition_of_done[1].target, 3);
    assert.match(flattenGoalOutcomeText(outcome), /APY >= 3%/);
  });

  it('projects goal target_date and goal_outcome in buildIndexes', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'goal-dod-idx-'));
    try {
      mkdirSync(join(tmp, 'content/goals'), { recursive: true });
      mkdirSync(join(tmp, 'content/vocab'), { recursive: true });
      mkdirSync(join(tmp, 'content/policies'), { recursive: true });
      writeFileSync(join(tmp, 'content/vocab/members.yml'), 'members:\n  - name: lead\n');
      writeFileSync(join(tmp, 'content/vocab/tags.yml'), 'tags: [Ops]\n');
      writeFileSync(join(tmp, 'content/vocab/areas.yml'), 'areas: [{ name: Core }]\n');
      writeFileSync(join(tmp, 'content/vocab/entities.yml'), 'entities: []\n');
      writeFileSync(join(tmp, 'content/vocab/repos.yml'), 'repos: []\n');
      writeFileSync(join(tmp, 'content/policies/governance.yml'), 'sources_policy: {}\n');
      writeFileSync(
        join(tmp, 'content/goals/goal_sample.md'),
        `---
id: goal_sample
type: goal
title: Sample Goal
created_at: 2026-12-01
updated_at: 2026-12-01
status: active
owner: lead
target_date: 2026-12-31
definition_of_done:
  - id: qual-1
    kind: qualitative
    criterion: Docs updated
    status: open
  - id: quant-1
    kind: quantitative
    criterion: Errors == 0
    metric: Validation errors
    operator: "=="
    target: 0
    unit: count
---

Sample body.
`
      );
      const { manifest } = buildIndexes(tmp);
      const entry = manifest.find((e) => e.id === 'goal_sample');
      assert.ok(entry);
      assert.equal(entry.target_date, '2026-12-31');
      assert.ok(entry.goal_outcome);
      assert.equal(entry.goal_outcome.definition_of_done.length, 2);
      assert.equal(entry.goal_outcome.definition_of_done[0].kind, 'qualitative');
      assert.equal(entry.goal_outcome.definition_of_done[1].kind, 'quantitative');
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
