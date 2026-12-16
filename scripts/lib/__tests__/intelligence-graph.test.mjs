// End-to-end tests for the slimmed JSONL-only hey-mgmt Knowledge Graph.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, cpSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { assemble, build } from '../intelligence/lib/build.mjs';
import { openGraph, getNode, resolveNodeId, neighborhood, path as findPath, children, backlinks } from '../intelligence/lib/query.mjs';
import { exportFromGraph } from '../intelligence/lib/sanitize.mjs';
import { freshnessOf } from '../intelligence/lib/freshness.mjs';
import { buildIndexes } from '../indexer.mjs';
import { compileContextPack } from '../context-pack.mjs';
import { showDependency } from '../deps.mjs';

const FIXTURE = resolve(dirname(fileURLToPath(import.meta.url)), 'fixtures/mgmt-mini');
const edgeStr = (e) => `${e.src} ${e.rel} ${e.dst}`;

function scratch() {
  const dir = mkdtempSync(resolve(tmpdir(), 'kg-jsonl-'));
  const mgmt = join(dir, 'mgmt');
  cpSync(FIXTURE, mgmt, { recursive: true });
  const jsonlPath = join(mgmt, '.kg', 'graph.jsonl');
  const outDir = join(mgmt, '.kg');
  const rebuild = () => {
    build({ mgmtRoot: mgmt, outDir, jsonlPath });
    return openGraph(jsonlPath);
  };
  return { dir, mgmt, outDir, jsonlPath, rebuild, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test('adapters: mgmt + vocab + skills + questions + tacit + memory + system join cleanly', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: engineer\n  - name: bob\n    role: engineer\n');
    writeFileSync(join(mgmt, 'content/vocab/areas.yml'), 'areas:\n  - name: SuperearnCore\n    status: active\n');
    writeFileSync(join(mgmt, 'content/vocab/tags.yml'), 'tags:\n  - Engineering\n  - ChangeImpact\n');
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: CoreVault\n    type: product\n    aliases: [core-vault]\n');
    writeFileSync(join(mgmt, 'content/vocab/repos.yml'), `orgs:
  - id: acme-io
    relationship: primary
repos:
  - name: core-service
    org: acme-io
    status: active
    remote: https://github.com/acme-io/core-service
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
  - id: vendor.api.primary
    provider: CloudVendor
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
    assert.ok(authored.includes('mgmt:task_one depends_on_ext vocab:dep:vendor.api.primary'));
    assert.ok(authored.includes('skill:deploy-helper implements mgmt:playbook_deploy'));
    assert.ok(authored.includes('skill:deploy-helper governs vocab:repo:core-service'));
    assert.ok(authored.includes('question:q_1 mentions mgmt:task_one'));
    assert.ok(authored.includes('question:q_1 spawns mgmt:task_two'));
    assert.ok(authored.includes('tacit:t_1 governs skill:deploy-helper'));

    const g = rebuild();
    assert.equal(resolveNodeId(g, 'task_one'), 'mgmt:task_one');
    assert.equal(resolveNodeId(g, 'deploy-helper'), 'skill:deploy-helper');
    assert.equal(resolveNodeId(g, 'CoreVault'), 'vocab:entity:CoreVault');
    assert.ok(getNode(g, 'task_one'));
    const nb = neighborhood(g, 'skill:deploy-helper', { hops: 1 });
    assert.ok(nb.edges.length >= 2);
    const bl = backlinks(g, 'playbook_deploy');
    assert.ok(bl.implements?.length >= 1);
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

    const g = rebuild();
    assert.equal(getNode(g, 'question:q_hidden'), null);
    assert.ok(getNode(g, 'question:q_shared'));
    assert.equal(getNode(g, 'tacit:t_hidden'), null);
    assert.ok(getNode(g, 'tacit:t_shared'));
    assert.equal(getNode(g, 'mem:eb/feedback_priv'), null);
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

    const g = rebuild();
    assert.equal(findPath(g, 'note_a', 'note_b', { viaVocab: false }), null);
    const via = findPath(g, 'note_a', 'note_b', { viaVocab: true });
    assert.equal(via.length, 2);
    assert.ok(via.some((e) => e.dst === 'vocab:entity:Kaia'));
  } finally {
    cleanup();
  }
});

test('sanitized public export excludes private namespaces and external_dep with zero dangling edges', () => {
  const { mgmt, rebuild, cleanup } = scratch();
  try {
    mkdirSync(join(mgmt, 'content/vocab'), { recursive: true });
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: AppVault\n    type: product\n');
    writeFileSync(join(mgmt, 'content/vocab/external-dependencies.yml'), 'version: 1\ndependencies:\n  - id: cex.route\n    provider: CloudVendor\n    what: route\n    used_by:\n      tasks: [task_one]\n');
    mkdirSync(join(mgmt, 'workspace/alice/questions'), { recursive: true });
    writeFileSync(join(mgmt, 'workspace/alice/questions/events-2026-12.jsonl'), JSON.stringify({
      event_id: 'q1', ts: '2026-12-01T00:00:00Z', member: 'alice', id: 'q_1', op: 'log', question: 'Q?', locus: 'task_one',
    }) + '\n');

    const g = rebuild();
    const { nodes, edges } = exportFromGraph(g, { scope: 'public', format: 'json' });
    const ids = new Set(nodes.map((n) => n.id));
    assert.ok(ids.has('mgmt:task_one'));
    assert.ok(ids.has('vocab:entity:AppVault'));
    assert.equal(ids.has('vocab:dep:cex.route'), false);
    assert.equal(ids.has('question:q_1'), false);
    assert.equal(ids.has('mem:alice/feedback_push_hazard'), false);
    assert.equal(ids.has('ext:kn_01'), false);
    for (const e of edges) {
      assert.ok(ids.has(e.src) && ids.has(e.dst), `dangling exported edge: ${e.src} -> ${e.dst}`);
    }
  } finally {
    cleanup();
  }
});

test('consumers: compileContextPack & showDependency use JSONL KG typed edges, skills, and open questions', () => {
  const dir = mkdtempSync(resolve(tmpdir(), 'kg-jsonl-consumers-'));
  const mgmt = join(dir, 'mgmt');
  const jsonlPath = join(mgmt, '.kg', 'graph.jsonl');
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
    writeFileSync(join(mgmt, 'content/vocab/entities.yml'), 'entities:\n  - canonical: AppVault\n    type: product\n');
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
    build({ mgmtRoot: mgmt, outDir, jsonlPath });

    const pack = compileContextPack({
      repoRoot: mgmt,
      mode: 'explore',
      intent: 'First task',
      query: 'task_one',
      limit: 10,
    });
    assert.ok(pack.open_questions.some((q) => q.includes('question:q_open: Is task_one safe?')));
    assert.ok(pack.candidates.some((c) => c.id === 'skill:core-check'));

    const shown = showDependency({ repoRoot: mgmt, id: 'note_contract' });
    assert.ok(shown);
    assert.ok(shown.related_artifacts.some((r) => r.id === 'task_one' && r.context === 'supports'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('freshness verdicts across namespaces', () => {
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
