// End-to-end tests for the self-contained hey-mgmt Knowledge Graph (v3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, writeFileSync, mkdirSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { assemble, build } from '../intelligence/lib/build.mjs';
import { openDb, getNode, resolveNodeId, neighborhood, path as findPath, children, search, guidance, rulesFor, queryFrames, findAnalogues, solveAnalogy } from '../intelligence/lib/query.mjs';
import { exportFromDb } from '../intelligence/lib/sanitize.mjs';
import { computeSourceSha256, discoverEncodingTargets, scanEncodedStatus, validateEncodedDoc, validatePredicateAtomicity, validateConceptSlug } from '../intelligence/lib/encoded-schema.mjs';
import { freshnessOf } from '../intelligence/lib/freshness.mjs';
import { buildIndexes } from '../indexer.mjs';
import { compileContextPack } from '../retrieval.mjs';
import { checkDependencies } from '../deps.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const HAS_LEDGERS = existsSync(resolve(HERE, '../questions.mjs')) && existsSync(resolve(HERE, '../tacit.mjs'));
const HAS_FISHER_KG_CLI = existsSync(resolve(HERE, '../../../workspace/fisher/kg-maintenance/cli.mjs'));

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/mgmt-mini');
const edgeStr = (e) => `${e.src} ${e.rel} ${e.dst}`;

function scratch() {
  const dir = mkdtempSync(resolve(tmpdir(), 'kg-v3-'));
  const mgmt = join(dir, 'mgmt');
  cpSync(FIXTURE, mgmt, { recursive: true });
  const dbPath = join(mgmt, '.kg', 'graph.sqlite');
  const outDir = join(mgmt, '.kg');
  const rebuild = () => {
    build({ mgmtRoot: mgmt, outDir, dbPath });
    return openDb(dbPath);
  };
  return { dir, mgmt, outDir, dbPath, rebuild, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('v3 adapters: mgmt + vocab + skills + questions + tacit + memory + fisher join cleanly', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n  - name: bob\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n  - ChangeImpact\n');
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: VaultJPY\n    type: product\n    aliases: [jpy-vault]\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), `orgs:
  - id: example-org
    relationship: primary
repos:
  - name: core-service
    org: example-org
    status: active
    remote: https://github.com/example-org/core-service
situations:
  - id: core-contract-work
    title: Core contract work
    when: editing contracts
    keywords: [contract]
    targets:
      - repo: core-service
        mode: primary
        playbooks: [playbook_deploy]
`);
    writeFileSync(join(mgmt, 'content/vocab/external-dependencies.yml'), `version: 1
updated: 2026-12-01
dependencies:
  - id: bybit.usdt.kaia
    provider: Bybit
    kind: cex-network
    what: USDT via Kaia
    criticality: live
    used_by:
      tasks: [task_one]
      repos: [core-service]
`);

    mkdirSync(join(mgmt, 'skills/deploy-helper'), { recursive: true });
    writeFileSync(join(mgmt, 'skills/deploy-helper/SKILL.md'), `---
name: deploy-helper
description: Deploy helper skill
owner: alice
applies_to: [core-service]
---
Follow playbook_deploy before shipping.
`);

    mkdirSync(join(mgmt, 'workspace/alice/questions'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/questions/events-2026-12.jsonl'), JSON.stringify({
      event_id: 'qev_1', ts: '2026-12-01T10:00:00Z', member: 'alice', id: 'q_1', op: 'log',
      question: 'Why does deploy need a dry run?', kind: 'why', locus: 'task_one', led_to: ['task_two'], status: 'open',
    }) + '\n');

    mkdirSync(join(mgmt, 'workspace/alice/tacit'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/tacit/events-2026-12.jsonl'), [
      JSON.stringify({
        schema: 'hey.tacit.event.v1', event_id: 'tev_1', member: 'alice', ts: '2026-12-01T10:00:00Z',
        id: 't_1', op: 'capture', kind: 'instruction', layer: 'know-how', severity: 'high',
        pattern: 'Always dry-run before prod deploy', source: 'cli',
      }),
      JSON.stringify({
        schema: 'hey.tacit.event.v1', event_id: 'tev_2', member: 'alice', ts: '2026-12-01T11:00:00Z',
        id: 't_1', op: 'promote', layer: 'team-standard', target_ref: 'skills/deploy-helper/SKILL.md',
      }),
    ].join('\n') + '\n');

    const { edges, report } = assemble({ mgmtRoot: mgmt });
    const authored = edges.filter((e) => !e.derived).map(edgeStr);
    assert.equal(report.dangling.length, 0);
    assert.equal(report.identityViolations.length, 0);
    assert.ok(authored.includes('vocab:situation:core-contract-work routes_to vocab:repo:core-service'));
    assert.ok(authored.includes('vocab:situation:core-contract-work routes_to mgmt:playbook_deploy'));
    assert.ok(authored.includes('mgmt:task_one depends_on_ext vocab:dep:bybit.usdt.kaia'));
    assert.ok(authored.includes('skill:deploy-helper implements mgmt:playbook_deploy'));
    assert.ok(authored.includes('skill:deploy-helper governs vocab:repo:core-service'));
    if (HAS_LEDGERS) {
      assert.ok(authored.includes('question:q_1 mentions mgmt:task_one'));
      assert.ok(authored.includes('question:q_1 spawns mgmt:task_two'));
      assert.ok(authored.includes('tacit:t_1 governs skill:deploy-helper'));
    }

    const db = rebuild();
    assert.equal(resolveNodeId(db, 'task_one'), 'mgmt:task_one');
    assert.equal(resolveNodeId(db, 'deploy-helper'), 'skill:deploy-helper');
    assert.equal(resolveNodeId(db, 'VaultJPY'), 'vocab:entity:VaultJPY');
    assert.ok(getNode(db, 'task_one'));
    assert.ok(search(db, 'deploy', { ns: 'skill' }).some((n) => n.id === 'skill:deploy-helper'));
    db.close();
  } finally {
    cleanup();
  }
});

test('prompt-privacy opt-in excludes questions, tacit, and memories unless consent is true', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n  - name: eb\n    role: engineer\n');
    mkdirSync(join(mgmt, 'workspace/eb/questions'), { recursive: true });
    mkdirSync(join(mgmt, 'workspace/eb/tacit'), { recursive: true });
    mkdirSync(join(mgmt, 'workspace/eb/memory'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/eb/profile.md'), '# EB\n\n## Prompt Privacy\nprivate by default; sharing is opt-in\n');
    writeFileSync(join(mgmt, 'workspace/eb/memory/feedback_priv.md'), '---\nname: priv\n---\nPrivate note.\n');
    writeFileSync(join(mgmt, 'workspace/eb/questions/events-2026-12.jsonl'), [
      JSON.stringify({ event_id: 'q1', ts: '2026-12-01T00:00:00Z', member: 'eb', id: 'q_hidden', op: 'log', question: 'Hidden?', consent: false }),
      JSON.stringify({ event_id: 'q2', ts: '2026-12-01T00:00:00Z', member: 'eb', id: 'q_shared', op: 'log', question: 'Shared?', consent: true }),
    ].join('\n') + '\n');
    writeFileSync(join(mgmt, 'workspace/eb/tacit/events-2026-12.jsonl'), [
      JSON.stringify({ schema: 'hey.tacit.event.v1', event_id: 't1', ts: '2026-12-01T00:00:00Z', member: 'eb', id: 't_hidden', op: 'capture', kind: 'taste', pattern: 'Hidden taste', consent: false }),
      JSON.stringify({ schema: 'hey.tacit.event.v1', event_id: 't2', ts: '2026-12-01T00:00:00Z', member: 'eb', id: 't_shared', op: 'capture', kind: 'taste', pattern: 'Shared taste', consent: true }),
    ].join('\n') + '\n');

    const db = rebuild();
    assert.equal(getNode(db, 'question:q_hidden'), null);
    assert.equal(getNode(db, 'tacit:t_hidden'), null);
    if (HAS_LEDGERS) {
      assert.ok(getNode(db, 'question:q_shared'));
      assert.ok(getNode(db, 'tacit:t_shared'));
    }
    assert.equal(getNode(db, 'mem:eb/feedback_priv'), null);
    db.close();
  } finally {
    cleanup();
  }
});

test('path avoids vocab hub shortcuts by default and allows them with viaVocab: true', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: Kaia\n    type: chain\n');
    writeFileSync(join(mgmt, 'content/notes/note_a.md'), '---\nid: note_a\ntype: note\ntitle: Note A\ncreated_at: 2026-12-01\nupdated_at: 2026-12-01\nentities: [Kaia]\n---\n');
    writeFileSync(join(mgmt, 'content/notes/note_b.md'), '---\nid: note_b\ntype: note\ntitle: Note B\ncreated_at: 2026-12-01\nupdated_at: 2026-12-01\nentities: [Kaia]\n---\n');

    const db = rebuild();
    assert.equal(findPath(db, 'note_a', 'note_b', { viaVocab: false }), null);
    const via = findPath(db, 'note_a', 'note_b', { viaVocab: true });
    assert.equal(via.length, 2);
    assert.ok(via.some((e) => e.dst === 'vocab:entity:Kaia'));
    db.close();
  } finally {
    cleanup();
  }
});

test('sanitized public export excludes private namespaces and external_dep with zero dangling edges', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: EarnUSDT\n    type: product\n');
    writeFileSync(join(mgmt, 'content/vocab/external-dependencies.yml'), 'version: 1\ndependencies:\n  - id: cex.route\n    provider: Bybit\n    what: route\n    used_by:\n      tasks: [task_one]\n');
    mkdirSync(join(mgmt, 'workspace/alice/questions'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/questions/events-2026-12.jsonl'), JSON.stringify({
      event_id: 'q1', ts: '2026-12-01T00:00:00Z', member: 'alice', id: 'q_1', op: 'log', question: 'Q?', locus: 'task_one',
    }) + '\n');

    const db = rebuild();
    const { nodes, edges } = exportFromDb(db, { scope: 'public', format: 'json' });
    const ids = new Set(nodes.map((n) => n.id));
    assert.ok(ids.has('mgmt:task_one'));
    assert.ok(ids.has('vocab:entity:EarnUSDT'));
    assert.equal(ids.has('vocab:dep:cex.route'), false);
    assert.equal(ids.has('question:q_1'), false);
    assert.equal(ids.has('mem:alice/feedback_push_hazard'), false);
    assert.equal(ids.has('ext:kn_01'), false);
    for (const e of edges) {
      assert.ok(ids.has(e.src) && ids.has(e.dst), `dangling exported edge: ${e.src} -> ${e.dst}`);
    }
    db.close();
  } finally {
    cleanup();
  }
});

test('consumers: compileContextPack & checkDependencies use KG typed edges, skills, and open questions', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'kg-v3-consumers-'));
  const mgmt = join(dir, 'mgmt');
  const dbPath = join(mgmt, '.kg', 'graph.sqlite');
  const outDir = join(mgmt, '.kg');
  try {
    mkdirSync(join(mgmt, 'content/tasks'), { recursive: true });
    mkdirSync(join(mgmt, 'content/notes'), { recursive: true });
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    mkdirSync(join(mgmt, 'content/policies'), { recursive: true });
    writeFileSync(join(mgmt, 'content/policies/governance.yml'), 'sources_policy: {}\n');
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n  - ChangeImpact\n');
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: VaultUSD\n    type: product\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), 'orgs: []\nrepos:\n  - name: core-service\n    status: active\n');

    writeFileSync(join(mgmt, 'content/tasks/task_one.md'), `---
id: task_one
type: task
title: First task
created_at: 2026-12-01
updated_at: 2026-12-01
owner: alice
area: Core
status: ready
iteration: 2026-W49
definition_of_done:
  - Complete task one
---
Body of task_one.
`);

    // Add an owned skill referencing task_one & a ChangeImpact note
    mkdirSync(join(mgmt, 'skills/core-check'), { recursive: true });
    writeFileSync(join(mgmt, 'skills/core-check/SKILL.md'), '---\nname: core-check\nowner: alice\ndescription: check\n---\nSee task_one.\n');
    mkdirSync(join(mgmt, 'workspace/alice/questions'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/questions/events-2026-12.jsonl'), JSON.stringify({
      event_id: 'q1', ts: '2026-12-01T00:00:00Z', member: 'alice', id: 'q_open', op: 'log',
      question: 'Is task_one safe?', locus: 'task_one', status: 'open',
    }) + '\n');

    writeFileSync(join(mgmt, 'content/notes/note_contract.md'), `---
id: note_contract
type: note
title: Core contract guard
created_at: 2026-12-01
updated_at: 2026-12-01
owner: alice
area: Core
status: active
tags: [ChangeImpact]
relations:
  - type: supports
    target: task_one
sources:
  - kind: doc
    ref: ARCHITECTURE.md
x_change_contract:
  triggers:
    repos: [core-service]
  obligations:
    - severity: required
      title: Check core
      actions: [Verify task_one]
---
`);

    buildIndexes(mgmt);
    build({ mgmtRoot: mgmt, outDir, dbPath });

    const pack = compileContextPack({
      repoRoot: mgmt,
      mode: 'explore',
      intent: 'First task',
      query: 'task_one',
      limit: 10,
    });
    if (HAS_LEDGERS) {
      assert.ok(pack.open_questions.some((q) => q.includes('question:q_open: Is task_one safe?')));
      assert.ok(pack.candidates.some((c) => c.id === 'skill:core-check'));
    }

    const depRes = checkDependencies({ repoRoot: mgmt, intent: 'update core-service' });
    assert.equal(depRes.matches.length, 1);
    if (HAS_LEDGERS) {
      assert.ok(depRes.matches[0].related_artifacts.some((r) => r.id === 'task_one' && r.context === 'supports'));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('freshness verdicts across v3 namespaces', () => {
  const now = Date.parse('2026-12-03T00:00:00Z');
  assert.equal(freshnessOf({ ns: 'ext', as_of: '2026-06-01T00:00:00Z', status: 'indexed' }, now).verdict, 'stale');
  assert.equal(freshnessOf({ ns: 'ext', as_of: '2026-12-01T00:00:00Z' }, now).verdict, 'fresh');
  assert.equal(freshnessOf({ ns: 'mgmt', as_of: '2026-01-01T00:00:00Z', status: 'done' }, now).verdict, 'n/a');
  assert.equal(freshnessOf({ ns: 'mgmt', as_of: '2026-01-01T00:00:00Z', status: 'doing' }, now).verdict, 'stale');
  assert.equal(freshnessOf({ ns: 'question', as_of: '2026-11-20T00:00:00Z', status: 'open' }, now).verdict, 'fresh');
  assert.equal(freshnessOf({ ns: 'question', as_of: '2026-01-01T00:00:00Z', status: 'answered' }, now).verdict, 'n/a');
  assert.equal(freshnessOf({ ns: 'tacit', as_of: '2026-01-01T00:00:00Z', status: 'adopted' }, now).verdict, 'n/a');
  assert.equal(freshnessOf({ ns: 'vocab', as_of: null }, now).verdict, 'n/a');
});

test('kg-encoded/v1: validates, projects rule:* & proc:*, serves guidance/rules/deps, and sanitizes I5', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), `repos:
  - name: core-service
    org: example-org
    status: active
`);
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), `entities:
  - canonical: VaultJPY
    type: product
`);
    mkdirSync(join(mgmt, 'content/policies'), { recursive: true });
    writeFileSync(join(mgmt, 'content/policies/governance.yml'), 'version: 1\nsanitization:\n  forbidden_patterns:\n    - "PartnerAlpha"\n');
    mkdirSync(join(mgmt, 'content/decisions'), { recursive: true });
    const adrRaw = `---
id: decision_core-invariant
type: decision
title: "ADR: Core Invariant"
status: active
decision_status: accepted
owner: alice
created_at: 2026-12-01
updated_at: 2026-12-01
sources:
  - kind: doc
    ref: ARCHITECTURE.md
---
Always dry-run before prod apply.
`;
    writeFileSync(join(mgmt, 'content/decisions/decision_core-invariant.md'), adrRaw);

    const pbRaw = `---
id: playbook_deploy
type: playbook
title: Deploy Playbook
status: active
owner: alice
created_at: 2026-12-01
updated_at: 2026-12-01
---
1. Run dry-run
2. Apply
`;
    writeFileSync(join(mgmt, 'content/playbooks/playbook_deploy.md'), pbRaw);

    mkdirSync(join(mgmt, 'index/kg-encoded'), { recursive: true });
    const adrSha = computeSourceSha256(adrRaw);
    const pbSha = computeSourceSha256(pbRaw);

    writeFileSync(join(mgmt, 'index/kg-encoded/decision_core-invariant.yml'), `schema: kg-encoded/v1
source_id: mgmt:decision_core-invariant
source_path: content/decisions/decision_core-invariant.md
source_sha256: ${adrSha}
encoded_by: agent:codex
encoded_at: 2026-12-03
summary: Core invariant for safe prod deploys
propositions:
  - id: dry_run_first
    kind: invariant
    statement: "Always run dry-run before applying changes to core-service."
    when: "Deploying core-service"
    must_not: "Skip dry-run in production"
    verify: "Dry-run exits 0"
    severity: required
    governs: [vocab:repo:core-service, vocab:entity:VaultJPY]
    triggers:
      repos: [core-service]
      entities: [VaultJPY]
  - id: partner_secret_leak
    kind: claim
    statement: "Internal PartnerAlpha integration note should be stripped on public export."
    severity: info
    governs: [vocab:repo:core-service]
`);

    writeFileSync(join(mgmt, 'index/kg-encoded/playbook_deploy.yml'), `schema: kg-encoded/v1
source_id: mgmt:playbook_deploy
source_path: content/playbooks/playbook_deploy.md
source_sha256: ${pbSha}
encoded_by: agent:codex
encoded_at: 2026-12-03
summary: Two-step deploy procedure
procedure:
  cycle_policy: acyclic
  nodes:
    - id: start
      kind: start
      title: Start deploy
    - id: dry_run
      kind: check
      title: Run dry-run
      tool: "apply --dry-run"
    - id: end
      kind: end
      title: Deploy complete
  edges:
    - src: start
      rel: leads_to
      dst: dry_run
      guidance: "Run dry-run first"
      pitfalls: "Never skip dry-run"
    - src: dry_run
      rel: leads_to
      dst: end
      condition: "dry-run exits 0"
      guidance: "Proceed to apply"
`);

    const { report } = assemble({ mgmtRoot: mgmt });
    assert.equal(report.encodedErrors.length, 0);
    assert.equal(report.identityViolations.length, 0);

    const db = rebuild();
    const rList = rulesFor(db, 'core-service');
    assert.equal(rList.length, 2);
    assert.equal(rList[0].id, 'rule:decision_core-invariant/dry_run_first');

    const g = guidance(db, 'playbook_deploy', { at: 'start', hops: 2 });
    assert.equal(g.steps.length, 3);
    assert.equal(g.transitions.length, 2);
    assert.ok(g.text.includes('Never skip dry-run'));

    mkdirSync(join(mgmt, 'index'), { recursive: true });
    writeFileSync(join(mgmt, 'index/dependencies.json'), JSON.stringify({ generated_at: new Date().toISOString(), dependencies: [] }));
    const depRes = checkDependencies({ repoRoot: mgmt, intent: 'deploy core-service for VaultJPY' });
    if (Array.isArray(depRes.encoded_rules)) {
      assert.ok(depRes.encoded_rules.some((r) => r.id === 'rule:decision_core-invariant/dry_run_first'));
    }

    const pub = exportFromDb(db, { scope: 'public', mgmtRoot: mgmt });
    assert.ok(pub.nodes.some((n) => n.id === 'rule:decision_core-invariant/dry_run_first'));
    assert.ok(!pub.nodes.some((n) => n.id === 'rule:decision_core-invariant/partner_secret_leak'));
    assert.ok(pub.nodes.some((n) => n.id === 'proc:playbook_deploy/dry_run'));
    db.close();

    // Verify stale SHA-256 & DAG cycle validation failures
    const staleCheck = validateEncodedDoc(
      { schema: 'kg-encoded/v1', source_id: 'mgmt:playbook_deploy', source_path: 'content/playbooks/playbook_deploy.md', source_sha256: 'sha256:deadbeef', encoded_by: 'agent:codex', encoded_at: '2026-12-03', summary: 'x' },
      { encoded_path: 'index/kg-encoded/playbook_deploy.yml', source_id: 'mgmt:playbook_deploy', source_path: 'content/playbooks/playbook_deploy.md', expected_sha256: pbSha, kind: 'playbook', expects_procedure: true, expects_propositions: false },
      {}
    );
    assert.equal(staleCheck.stale, true);
    assert.ok(staleCheck.errors.length > 0);

    const cycleCheck = validateEncodedDoc(
      {
        schema: 'kg-encoded/v1', source_id: 'mgmt:playbook_deploy', source_path: 'content/playbooks/playbook_deploy.md',
        source_sha256: pbSha, encoded_by: 'agent:codex', encoded_at: '2026-12-03', summary: 'x',
        procedure: {
          cycle_policy: 'acyclic',
          nodes: [
            { id: 'start', kind: 'start', title: 'S' },
            { id: 'a', kind: 'action', title: 'A' },
            { id: 'end', kind: 'end', title: 'E' },
          ],
          edges: [
            { src: 'start', rel: 'leads_to', dst: 'a', guidance: 'go' },
            { src: 'a', rel: 'leads_to', dst: 'start', guidance: 'loop' },
            { src: 'a', rel: 'leads_to', dst: 'end', guidance: 'done' },
          ],
        },
      },
      { encoded_path: 'index/kg-encoded/playbook_deploy.yml', source_id: 'mgmt:playbook_deploy', source_path: 'content/playbooks/playbook_deploy.md', expected_sha256: pbSha, kind: 'playbook', expects_procedure: true, expects_propositions: false },
      {}
    );
    assert.ok(cycleCheck.errors.some((e) => e.includes('cycle detected')));

    // 1. Metadata-only frontmatter bump (updated_at, tags) must NOT trigger staleness
    const bumpedAdrRaw = adrRaw.replace('updated_at: 2026-12-01', 'updated_at: 2026-12-03\ntags:\n  - Engineering');
    writeFileSync(join(mgmt, 'content/decisions/decision_core-invariant.md'), bumpedAdrRaw);
    assert.equal(assemble({ mgmtRoot: mgmt }).report.encodedErrors.length, 0);

    // 2. Adding a new active playbook without index/kg-encoded/*.yml emits a warning in default mode,
    //    and a hard error only when strictEncoded is enabled (Fisher post-encoding gate).
    writeFileSync(join(mgmt, 'content/playbooks/playbook_missing-encoded.md'), `---
id: playbook_missing-encoded
type: playbook
title: Missing Encoded
status: active
owner: alice
created_at: 2026-12-03
updated_at: 2026-12-03
---
Step 1: Do something.
`);
    const missingRep = assemble({ mgmtRoot: mgmt }).report;
    assert.equal(missingRep.encodedErrors.length, 0);
    assert.ok(missingRep.encodedWarnings.some((w) => w.warning.includes('missing kg-encoded/v1 YAML')));

    const missingStrictRep = assemble({ mgmtRoot: mgmt, strictEncoded: true }).report;
    assert.ok(missingStrictRep.encodedErrors.some((e) => e.error.includes('missing kg-encoded/v1 YAML')));

    // 3. Orphan YAML in index/kg-encoded/ warns in default mode and fails in strictEncoded mode
    writeFileSync(join(mgmt, 'index/kg-encoded/playbook_orphan-retired.yml'), 'schema: kg-encoded/v1\n');
    const orphanRep = assemble({ mgmtRoot: mgmt }).report;
    assert.equal(orphanRep.encodedErrors.length, 0);
    assert.ok(orphanRep.encodedWarnings.some((w) => w.warning.includes('orphan encoded YAML')));

    const orphanStrictRep = assemble({ mgmtRoot: mgmt, strictEncoded: true }).report;
    assert.ok(orphanStrictRep.encodedErrors.some((e) => e.error.includes('orphan encoded YAML')));

    // 4. Structural YAML errors (DAG cycle or secret leak) remain hard errors even in non-strict mode
    writeFileSync(join(mgmt, 'index/kg-encoded/playbook_deploy.yml'), `schema: kg-encoded/v1
source_id: mgmt:playbook_deploy
source_path: content/playbooks/playbook_deploy.md
source_sha256: ${pbSha}
encoded_by: agent:codex
encoded_at: 2026-12-03
summary: Broken DAG
procedure:
  cycle_policy: acyclic
  nodes:
    - id: start
      kind: start
      title: Start
    - id: a
      kind: action
      title: A
    - id: end
      kind: end
      title: End
  edges:
    - src: start
      rel: leads_to
      dst: a
      guidance: go
    - src: a
      rel: leads_to
      dst: start
      guidance: loop
    - src: a
      rel: leads_to
      dst: end
      guidance: done
`);
    const brokenRep = assemble({ mgmtRoot: mgmt }).report;
    assert.ok(brokenRep.encodedErrors.some((e) => e.error.includes('cycle detected')));
  } finally {
    cleanup();
  }
});

test('fisher kg-maintenance cli: prepare prunes orphans and verify stamps + rebuilds cleanly', { skip: !HAS_FISHER_KG_CLI }, async () => {
  const { runPrepare: runFisherKgPrepare, runVerify: runFisherKgVerify } = await import('../../../workspace/fisher/kg-maintenance/cli.mjs');
  const { mgmt, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), 'repos:\n  - name: core-service\n    org: example-org\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: JPYC\n    type: product\n');
    mkdirSync(join(mgmt, 'content/playbooks'), { recursive: true });
    writeFileSync(join(mgmt, 'content/playbooks/playbook_fisher-test.md'), `---
id: playbook_fisher-test
type: playbook
title: Fisher Test Playbook
status: active
owner: alice
created_at: 2026-12-03
updated_at: 2026-12-03
---
1. Check status
`);
    mkdirSync(join(mgmt, 'index/kg-encoded'), { recursive: true });
    writeFileSync(join(mgmt, 'index/kg-encoded/playbook_old-orphan.yml'), 'schema: kg-encoded/v1\n');

    const prep = runFisherKgPrepare(mgmt, { applyPrune: true, limit: 5 });
    assert.equal(prep.ok, true);
    assert.deepEqual(prep.pruned_orphans, ['index/kg-encoded/playbook_old-orphan.yml']);
    assert.equal(prep.needs_agent_encoding, true);
    assert.equal(prep.batch.length, 1);
    assert.equal(prep.batch[0].reason, 'missing');
    assert.ok(prep.vocab_hints.repos.includes('vocab:repo:core-service'));

    writeFileSync(join(mgmt, 'index/kg-encoded/playbook_fisher-test.yml'), `schema: kg-encoded/v1
source_id: mgmt:playbook_fisher-test
source_path: content/playbooks/playbook_fisher-test.md
source_sha256: placeholder
encoded_by: agent:fisher
encoded_at: 2026-12-03
summary: Fisher test playbook procedure
procedure:
  cycle_policy: acyclic
  nodes:
    - id: start
      kind: start
      title: Start
    - id: check
      kind: check
      title: Check status
    - id: end
      kind: end
      title: Done
  edges:
    - src: start
      rel: leads_to
      dst: check
      guidance: Check status
    - src: check
      rel: leads_to
      dst: end
      guidance: Complete
`);

    const ver = runFisherKgVerify(mgmt, { paths: 'index/kg-encoded/playbook_fisher-test.yml' });
    assert.equal(ver.ok, true);
    assert.equal(ver.remaining.missing, 0);
    assert.equal(ver.remaining.stale, 0);
    assert.equal(ver.remaining.invalid, 0);
    assert.equal(ver.remaining.orphans, 0);
  } finally {
    cleanup();
  }
});

test('ledgers link isolated question/tacit nodes to vocab repos & entities and stats tracks ungoverned_active_repos', { skip: !HAS_LEDGERS }, () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: Core\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), `repos:
  - name: design-research
    remote: https://github.com/example-org/design-research
    org: example-org
    status: active
    aliases: ["ExampleApp 디자인 템플릿"]
  - name: hey-mgmt
    org: example-org
    status: active
`);
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), `entities:
  - canonical: ExampleApp
    type: product
`);
    mkdirSync(join(mgmt, 'content/tasks'), { recursive: true });
    writeFileSync(join(mgmt, 'content/tasks/task_design-check.md'), `---
id: task_design-check
type: task
title: Check design-research template
status: doing
owner: alice
created_at: 2026-12-03
updated_at: 2026-12-03
sources:
  - kind: url
    ref: https://github.com/example-org/design-research/pull/1
definition_of_done: ["Verified"]
---
Review design-research.
`);
    mkdirSync(join(mgmt, 'workspace/alice/questions'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/questions/events-2026-12.jsonl'), `${JSON.stringify({
      event_id: 'qev_01', ts: '2026-12-03T01:00:00Z', member: 'alice', id: 'q_01', op: 'log',
      question: 'Should we fork ExampleApp 디자인 템플릿?', kind: 'premise', status: 'open',
    })}\n`);
    mkdirSync(join(mgmt, 'workspace/alice/tacit'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/tacit/events-2026-12.jsonl'), `${JSON.stringify({
      event_id: 'tev_01', ts: '2026-12-03T01:00:00Z', member: 'alice', id: 't_01', op: 'capture',
      pattern: 'Right-align numeric columns in tables', kind: 'taste', layer: 'personal', status: 'captured',
    })}\n`);

    const db = rebuild();
    const { report } = assemble({ mgmtRoot: mgmt });
    assert.equal(report.stats.isolated_by_ns.question ?? 0, 0);
    assert.equal(report.stats.isolated_by_ns.tacit ?? 0, 0);
    assert.ok(report.stats.ungoverned_active_repos.includes('vocab:repo:design-research'));

    const qLinks = db.prepare(`SELECT rel, dst FROM edges WHERE src='question:q_01' AND derived=0`).all();
    assert.ok(qLinks.some((e) => e.dst === 'vocab:repo:design-research'));
    const tLinks = db.prepare(`SELECT rel, dst FROM edges WHERE src='tacit:t_01' AND derived=0`).all();
    assert.ok(tLinks.some((e) => e.dst === 'vocab:repo:hey-mgmt'));
    db.close();
  } finally {
    cleanup();
  }
});

test('kg v3.2: anti-crystallization guards reject noun incorporation, light verbs, and carrier-dimension fusions', () => {
  const nominals = new Set(['ergonomics', 'jpyc', 'morpho', 'vasp']);
  for (const bad of [
    'study_sheet_ergonomics',
    'study_ergonomics',
    'short_hip3_perp',
    'run_retention_campaign',
    'enforce_vasp_perimeter',
    'ergonomics',
    'run',
    'perform',
  ]) {
    const res = validatePredicateAtomicity(bad, nominals);
    assert.equal(res.ok, false, `expected predicate "${bad}" to be rejected`);
  }
  for (const good of ['benchmark', 'improve', 'exchange', 'hedge', 'regulate', 'defer', 'depend_on', 'cut_over', 'fall_back']) {
    const res = validatePredicateAtomicity(good, nominals);
    assert.equal(res.ok, true, `expected predicate "${good}" to pass: ${res.reason}`);
  }

  assert.equal(validateConceptSlug('sheet_ergonomics').ok, false);
  assert.equal(validateConceptSlug('uniswap_swap_sheet_ergonomics').ok, false);
  assert.equal(validateConceptSlug('swap_sheet').ok, true);
  assert.equal(validateConceptSlug('ergonomics').ok, true);
  assert.equal(validateConceptSlug('limit_orderbook').ok, true);
});

test('kg v3.2: facets, repo.role, open_entities, n-ary frames, commutation, analogues, and analogy', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), `repos:
  - name: design-research
    role: research-corpus
    status: active
    aliases: ["design research"]
  - name: kaia-usdt-miniapp-frontend
    role: frontend
    status: active
  - name: core-service
    role: smart-contracts
    status: active
`);
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), `entities:
  - canonical: Morpho
    type: protocol
    facets: [lending, isolated-market, custom-oracle, curated-vault, evm]
  - canonical: Feather
    type: protocol
    facets: [lending, isolated-market, custom-oracle, curated-vault, kaia, evm]
  - canonical: Aave
    type: protocol
    facets: [lending, pooled-market, evm]
  - canonical: Rondo
    type: protocol
    facets: [fx-venue, limit-orderbook, kaia]
  - canonical: Ratio
    type: partner
    facets: [fx-venue, rfq, kaia]
  - canonical: Rhino
    type: protocol
    facets: [bridge, intent-bridge, multi-chain]
  - canonical: JPYC
    type: token
    facets: [stablecoin, jpy-pegged]
  - canonical: USDT
    type: asset
    facets: [stablecoin, usd-pegged]
`);
    mkdirSync(join(mgmt, 'content/decisions'), { recursive: true });
    const decMd = `---
id: decision_fx-design-test
type: decision
title: FX and UI design test
status: active
decision_status: accepted
owner: alice
created_at: 2026-12-03
updated_at: 2026-12-03
---
Body content for FX and UI frames.
`;
    writeFileSync(join(mgmt, 'content/decisions/decision_fx-design-test.md'), decMd);
    mkdirSync(join(mgmt, 'index/kg-encoded'), { recursive: true });
    writeFileSync(join(mgmt, 'index/kg-encoded/decision_fx-design-test.yml'), `schema: kg-encoded/v1
source_id: mgmt:decision_fx-design-test
source_path: content/decisions/decision_fx-design-test.md
source_sha256: ${computeSourceSha256(decMd)}
encoded_by: agent:test
encoded_at: 2026-12-03
summary: Test n-ary frames and open entities
propositions:
  - id: r1
    kind: rule
    statement: Rondo converts JPYC to USDT via limit_orderbook.
    severity: required
open_entities:
  - canonical: Uniswap
    type: protocol
    facets: [dex, amm, evm]
  - canonical: Hyperliquid
    type: dex
    facets: [perp-dex, limit-orderbook, hedge-venue]
concepts:
  - slug: swap_sheet
    title: Swap Sheet
  - slug: rate_table
    title: Rate Table
  - slug: ergonomics
    title: Ergonomics
  - slug: visual_alignment
    title: Visual Alignment
  - slug: limit_orderbook
    title: Limit Orderbook
  - slug: rfq
    title: RFQ
frames:
  - id: rondo_fx
    predicate: exchange
    stance: active
    statement: Rondo converts JPYC to USDT via limit_orderbook.
    args:
      source: "@ent:JPYC"
      target: "@ent:USDT"
      instrument:venue: "@ent:Rondo"
      instrument:mechanism: "@concept:limit_orderbook"
  - id: ratio_fx
    predicate: exchange
    stance: superseded
    statement: Ratio converts JPYC to USDT via rfq.
    args:
      source: "@ent:JPYC"
      target: "@ent:USDT"
      instrument:venue: "@ent:Ratio"
      instrument:mechanism: "@concept:rfq"
  - id: hl_hedge
    predicate: hedge
    stance: candidate
    statement: Hyperliquid candidate hedge using limit_orderbook.
    args:
      subject: "@ent:Hyperliquid"
      object: "@ent:JPYC"
      instrument:mechanism: "@concept:limit_orderbook"
  - id: defer_hl
    predicate: defer
    stance: active
    statement: Defer Hyperliquid due to funding budget.
    args:
      subject: "@ent:Morpho"
      object: "@frame:hl_hedge"
      condition: "19.4% > 10%"
  - id: bench_aave
    predicate: benchmark
    stance: observed
    statement: Benchmark Aave rate_table visual_alignment.
    args:
      subject: "@repo:design-research"
      object: "@concept:rate_table"
      criterion: "@concept:visual_alignment"
      reference: "@ent:Aave"
  - id: bench_uniswap
    predicate: benchmark
    stance: observed
    statement: Benchmark Uniswap swap_sheet ergonomics.
    args:
      subject: "@repo:design-research"
      object: "@concept:swap_sheet"
      criterion: "@concept:ergonomics"
      reference: "@ent:Uniswap"
  - id: improve_rondo
    predicate: improve
    stance: active
    statement: Improve Rondo swap_sheet ergonomics.
    args:
      subject: "@ent:Rondo"
      object: "@concept:swap_sheet"
      criterion: "@concept:ergonomics"
      locus: "@repo:kaia-usdt-miniapp-frontend"
`);

    const db = rebuild();
    const repoNode = getNode(db, 'design-research');
    assert.equal(repoNode.meta.role, 'research-corpus');
    assert.ok(repoNode.facets.includes('research-corpus'));

    // 1. Criterion join across different verbs (benchmark + improve)
    const ergoFrames = queryFrames(db, { where: ['criterion=ergonomics'] });
    assert.equal(ergoFrames.frames.length, 2);

    // 2. Paradigmatic commutation (--vary instrument:venue)
    const fxVary = queryFrames(db, { predicate: 'exchange', vary: 'instrument:venue' });
    assert.equal(fxVary.substitutions.length, 2);
    assert.deepEqual(fxVary.substitutions.map((s) => s.filler_title).sort(), ['Ratio', 'Rondo']);

    // 3. Higher-order meta-frame attachment
    const hlRes = queryFrames(db, { predicate: 'hedge' });
    assert.equal(hlRes.frames[0].meta_frames.length, 1);
    assert.equal(hlRes.frames[0].meta_frames[0].predicate, 'defer');

    // 4. FCA + Slot + Context analogues
    const morphoAna = findAnalogues(db, 'Morpho');
    assert.equal(morphoAna.analogues[0].title, 'Feather');
    assert.ok(morphoAna.analogues[0].only_in_candidate.includes('kaia'));

    const rondoAna = findAnalogues(db, 'Rondo');
    assert.equal(rondoAna.analogues[0].title, 'Ratio');

    // 5. Proportional analogy A : B :: C : ?
    const ans = solveAnalogy(db, 'Aave', 'rate_table', 'Uniswap');
    assert.equal(ans.answers[0].answer_id, 'concept:swap_sheet');
    assert.equal(ans.answers[0].confidence, 1);

    db.close();
  } finally {
    cleanup();
  }
});

test('kg-encoded/v1: superseded ADRs are optional, never trigger missing pending, and keep rules inactive', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/decisions'), { recursive: true });
    writeFileSync(
      join(mgmt, 'content/decisions/decision_old-policy.md'),
      `---
id: decision_old-policy
type: decision
title: "Old Policy"
created_at: 2026-06-01
updated_at: 2026-09-01
status: active
decision_status: superseded
owners: [alice]
sources:
  - type: doc
    ref: docs/old.md
---
Old policy.
`,
    );

    const statusBefore = scanEncodedStatus(mgmt);
    assert.equal(statusBefore.missing.length, 0);
    assert.equal(statusBefore.orphans.length, 0);

    const targets = discoverEncodingTargets(mgmt);
    const oldTarget = targets.find((t) => t.source_id === 'mgmt:decision_old-policy');
    assert.ok(oldTarget);
    assert.equal(oldTarget.optional, true);
    assert.equal(oldTarget.decision_status, 'superseded');

    mkdirSync(join(mgmt, 'index/kg-encoded'), { recursive: true });
    writeFileSync(
      join(mgmt, 'index/kg-encoded/decision_old-policy.yml'),
      `schema: kg-encoded/v1
source_id: mgmt:decision_old-policy
source_path: content/decisions/decision_old-policy.md
source_sha256: ${oldTarget.expected_sha256}
encoded_by: member:alice
encoded_at: 2026-09-01
summary: Historical superseded rule.
propositions:
  - id: old_rule
    kind: rule
    statement: Old single-venue rule no longer active.
    severity: required
`,
    );

    const statusAfter = scanEncodedStatus(mgmt);
    assert.equal(statusAfter.orphans.length, 0);
    assert.equal(statusAfter.fresh.length, 1);

    const db = rebuild();
    assert.equal(rulesFor(db, 'mgmt:decision_old-policy').length, 0);
    assert.equal(rulesFor(db, 'mgmt:decision_old-policy', { includeInactive: true }).length, 1);
    db.close();
  } finally {
    cleanup();
  }
});
