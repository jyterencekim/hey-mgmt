import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildOpenTaskDag,
  computeCriticalChains,
  workdaysBetween,
} from '../critical-chain.mjs';

function makeTask(id, overrides = {}) {
  return {
    id,
    type: 'task',
    title: `Task ${id}`,
    status: 'ready',
    priority: 'plan',
    owner: 'lead',
    due_date: null,
    relations_out: [],
    ...overrides,
  };
}

describe('critical-chain.mjs', () => {
  it('workdaysBetween skips weekends', () => {
    assert.equal(workdaysBetween('2026-12-07', '2026-12-14'), 5);
    assert.equal(workdaysBetween('2026-12-07', '2026-12-07'), 0);
    assert.equal(workdaysBetween('2026-12-14', '2026-12-07'), -5);
  });

  it('normalizes blocks, blocked_by, follows, and followed_by into a DAG and detects Red/Amber/Green chains', () => {
    const items = [
      makeTask('task_a', {
        status: 'ready',
        relations_out: [{ type: 'blocks', target: 'task_b' }],
      }),
      makeTask('task_b', {
        status: 'blocked',
        owner: 'alex',
        relations_out: [{ type: 'blocked_by', target: 'task_a' }],
      }),
      makeTask('task_c', {
        status: 'blocked',
        due_date: '2026-12-09',
        relations_out: [{ type: 'follows', target: 'task_b' }],
      }),
    ];

    const dag = buildOpenTaskDag(items);
    assert.deepEqual(dag.blockersById.get('task_c'), ['task_b']);
    assert.deepEqual(dag.dependentsById.get('task_a'), ['task_b']);
    assert.deepEqual(dag.dependentsById.get('task_b'), ['task_c']);

    const { chains, alertByTaskId, crossOwnerRisks } = computeCriticalChains(items, { today: '2026-12-07' });
    assert.equal(chains.length, 1);
    assert.equal(chains[0].zone, 'red');
    assert.equal(chains[0].workdays_left, 2);
    assert.equal(chains[0].max_chain_depth, 3);
    assert.deepEqual(chains[0].actionable_heads.map((h) => h.id), ['task_a']);
    assert.equal(crossOwnerRisks.length, 1);

    const headAlert = alertByTaskId.get('task_a');
    assert.equal(headAlert.zone, 'red');
    assert.equal(headAlert.anchor_id, 'task_c');
    assert.equal(headAlert.is_actionable_head, true);

    items[2].due_date = '2026-12-11';
    const amber = computeCriticalChains(items, { today: '2026-12-07' });
    assert.equal(amber.chains[0].zone, 'amber');

    items[2].due_date = '2026-12-18';
    const green = computeCriticalChains(items, { today: '2026-12-07' });
    assert.equal(green.chains[0].zone, 'green');
  });

  it('guards against cycles with 3-color DFS and never infinite-loops', () => {
    const items = [
      makeTask('task_x', {
        due_date: '2026-12-08',
        relations_out: [{ type: 'blocks', target: 'task_y' }],
      }),
      makeTask('task_y', {
        relations_out: [{ type: 'blocks', target: 'task_x' }],
      }),
    ];
    const result = computeCriticalChains(items, { today: '2026-12-07' });
    assert.equal(result.cycles.length, 1);
    assert.equal(result.chains.length, 0);
  });
});
