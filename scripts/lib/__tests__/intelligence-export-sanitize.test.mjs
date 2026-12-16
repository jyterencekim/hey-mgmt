import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isNodePermitted, sanitizeGraph, exportFromGraph } from '../intelligence/lib/sanitize.mjs';

describe('intelligence export and sanitization', () => {
  const sampleNodes = [
    {
      id: 'mgmt:decision_adr-goal-as-seventh-type',
      ns: 'mgmt',
      kind: 'decision',
      memory: 'semantic',
      title: 'Goal as Seventh Type',
      source: 'content/decisions/decision_adr-goal-as-seventh-type.md',
      tags: ['Engineering'],
    },
    {
      id: 'mgmt:meeting_2026-09-10-internal-sync',
      ns: 'mgmt',
      kind: 'meeting',
      memory: 'episodic',
      title: 'Internal Sync',
      source: 'content/meetings/2026/09/meeting_2026-09-10-internal-sync.md',
      tags: ['Internal'],
    },
    {
      id: 'mgmt:task_workspace-personal-notes',
      ns: 'mgmt',
      kind: 'task',
      memory: 'episodic',
      title: 'Personal Workspace Note',
      source: 'workspace/lead/tasks/task_personal.md',
      tags: [],
    },
    {
      id: 'mgmt:note_confidential-deal',
      ns: 'mgmt',
      kind: 'note',
      memory: 'episodic',
      title: 'Secret Deal',
      source: 'content/notes/note_secret.md',
      tags: ['Confidential'],
    },
    {
      id: 'vocab:entity:Postgres',
      ns: 'vocab',
      kind: 'entity',
      memory: 'semantic',
      title: 'Postgres V3',
      source: 'content/vocab/entities.yml',
      tags: [],
    },
    {
      id: 'ext:kn_slack_message_123',
      ns: 'ext',
      kind: 'slack-message',
      memory: 'episodic',
      title: 'Slack Chat',
      source: 'workspace/system/knowledge/2026-09.jsonl',
      tags: [],
    },
    {
      id: 'skill:ui-craft',
      ns: 'skill',
      kind: 'skill',
      memory: 'procedural',
      title: 'UI Craft',
      source: 'skills/ui-craft/SKILL.md',
      tags: [],
    },
    {
      id: 'mgmt:note_internal-partner',
      ns: 'mgmt',
      kind: 'note',
      memory: 'semantic',
      title: 'Internal Unifi LINE NEXT partner note',
      source: 'content/notes/note_partner.md',
      tags: [],
    },
  ];

  const sampleEdges = [
    // valid public-to-public edge
    {
      src: 'mgmt:decision_adr-goal-as-seventh-type',
      rel: 'supports',
      dst: 'vocab:entity:Postgres',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'verifier_confirmed',
    },
    // edge connecting to meeting (meeting is excluded in public scope)
    {
      src: 'mgmt:decision_adr-goal-as-seventh-type',
      rel: 'mentions',
      dst: 'mgmt:meeting_2026-09-10-internal-sync',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'source_asserted',
    },
    // edge connecting to workspace task (excluded in public scope)
    {
      src: 'mgmt:task_workspace-personal-notes',
      rel: 'implements',
      dst: 'mgmt:decision_adr-goal-as-seventh-type',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'source_asserted',
    },
    // edge connecting to confidential note (excluded in public scope)
    {
      src: 'mgmt:note_confidential-deal',
      rel: 'supports',
      dst: 'vocab:entity:Postgres',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'source_asserted',
    },
    // edge connecting to external slack message (excluded in public scope)
    {
      src: 'ext:kn_slack_message_123',
      rel: 'mentions',
      dst: 'mgmt:decision_adr-goal-as-seventh-type',
      asserted_by: 'agent:system',
      status: 'accepted',
      strength: 'heuristic_signal',
    },
    // edge between skill and vocab (both public)
    {
      src: 'skill:ui-craft',
      rel: 'mentions',
      dst: 'vocab:entity:Postgres',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'source_asserted',
    },
    // edge from internal partner note (excluded in public scope by I5)
    {
      src: 'mgmt:note_internal-partner',
      rel: 'mentions',
      dst: 'vocab:entity:Postgres',
      asserted_by: 'member:lead',
      status: 'accepted',
      strength: 'source_asserted',
    },
  ];

  it('filters nodes according to public policy', () => {
    assert.equal(isNodePermitted(sampleNodes[0], { scope: 'public' }), true); // decision in content/
    assert.equal(isNodePermitted(sampleNodes[1], { scope: 'public' }), false); // internal meeting
    assert.equal(isNodePermitted(sampleNodes[2], { scope: 'public' }), false); // workspace task
    assert.equal(isNodePermitted(sampleNodes[3], { scope: 'public' }), false); // confidential tag
    assert.equal(isNodePermitted(sampleNodes[4], { scope: 'public' }), true); // vocab entity Postgres
    assert.equal(isNodePermitted(sampleNodes[5], { scope: 'public' }), false); // ext slack message
    assert.equal(isNodePermitted(sampleNodes[6], { scope: 'public' }), true); // owned skill
    assert.equal(isNodePermitted(sampleNodes[7], { scope: 'public' }), false); // I5 partner note excluded
  });

  it('allows all nodes under scope: all', () => {
    for (const n of sampleNodes) {
      assert.equal(isNodePermitted(n, { scope: 'all' }), true);
    }
  });

  it('eliminates dangling edges when nodes are filtered out', () => {
    const { nodes, edges, stats } = sanitizeGraph({
      nodes: sampleNodes,
      edges: sampleEdges,
      options: { scope: 'public' },
    });

    assert.equal(stats.total_nodes, 8);
    assert.equal(stats.exported_nodes, 3); // decision, vocab:entity:Postgres, skill:ui-craft
    assert.equal(stats.excluded_nodes, 5);

    assert.equal(stats.total_edges, 7);
    assert.equal(stats.exported_edges, 2); // only the 2 edges between public nodes remain
    assert.equal(stats.excluded_edges, 5);

    const exportedNodeIds = new Set(nodes.map((n) => n.id));
    for (const e of edges) {
      assert.ok(exportedNodeIds.has(e.src), `src ${e.src} must exist in exported nodes`);
      assert.ok(exportedNodeIds.has(e.dst), `dst ${e.dst} must exist in exported nodes`);
    }
  });

  it('exports from graph correctly in jsonl/json format', () => {
    const graph = {
      nodes: new Map(sampleNodes.map((n) => [n.id, n])),
      edges: sampleEdges.map((e) => ({ ...e, derived: false })),
    };

    const { nodes, edges, stats } = exportFromGraph(graph, { scope: 'public' });
    assert.equal(nodes.length, 3);
    assert.equal(edges.length, 2);
    assert.equal(stats.exported_nodes, 3);
    assert.equal(stats.exported_edges, 2);
  });
});
