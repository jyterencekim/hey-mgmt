import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { assertArtifactUnlockedForActor, getArtifactLock } from '../artifact-lock.mjs';
import { validateFrontmatterSchema } from '../frontmatter-schema.mjs';

function makeMembersRoot() {
  const root = mkdtempSync(resolve(tmpdir(), 'artifact-lock-'));
  mkdirSync(resolve(root, 'content', 'vocab'), { recursive: true });
  writeFileSync(
    resolve(root, 'content', 'vocab', 'members.yml'),
    [
      'aliases:',
      '  lead: alice',
      '  system: fisher',
      'members:',
      '  - name: alice',
      '    role: lead',
      '  - name: bob',
      '    role: member',
      '  - name: fisher',
      '    role: agent-runtime',
      '    kind: system',
      '  - name: team',
      '    role: shared',
      '    kind: system',
    ].join('\n'),
    'utf8',
  );
  return root;
}

describe('artifact-lock (public-good default + explicit opt-in x_lock)', () => {
  it('allows unlocked artifacts for any human or system actor', () => {
    const root = makeMembersRoot();
    try {
      const artifact = { id: 'task_public-good', frontmatter: { owner: 'alice' } };
      assert.deepEqual(getArtifactLock(artifact), { mode: null, reason: null });
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'bob' }).locked, false);
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'fisher' }).locked, false);
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'agent' }).locked, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces x_lock: owner-only against non-owners and system actors while honoring owners[] and aliases', () => {
    const root = makeMembersRoot();
    try {
      const artifact = {
        id: 'decision_locked-policy',
        frontmatter: {
          owner: 'lead',
          owners: ['alice'],
          x_lock: 'owner-only',
          x_lock_reason: 'Requires owner sign-off',
        },
      };
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'alice' }).ok, true);
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'lead' }).actor, 'alice');
      assert.throws(
        () => assertArtifactUnlockedForActor(root, artifact, { actor: 'bob' }),
        /x_lock: owner-only.*Requires owner sign-off/,
      );
      assert.throws(
        () => assertArtifactUnlockedForActor(root, artifact, { actor: 'fisher' }),
        /x_lock: owner-only/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('enforces x_lock: human-only against system/agent actors while allowing any human member', () => {
    const root = makeMembersRoot();
    try {
      const artifact = {
        id: 'task_human-gate',
        frontmatter: { owner: 'alice', x_lock: 'human-only', x_lock_reason: 'Human confirmation required' },
      };
      assert.equal(assertArtifactUnlockedForActor(root, artifact, { actor: 'bob' }).ok, true);
      assert.throws(
        () => assertArtifactUnlockedForActor(root, artifact, { actor: 'agent' }),
        /x_lock: human-only.*Human confirmation required/,
      );
      assert.throws(
        () => assertArtifactUnlockedForActor(root, artifact, { actor: 'fisher' }),
        /x_lock: human-only/,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('validates x_lock and x_lock_reason in frontmatter schema', () => {
    const issues = [];
    validateFrontmatterSchema(
      {
        id: 'note_valid-lock',
        type: 'note',
        relativePath: 'notes/note_valid-lock.md',
        frontmatter: { x_lock: 'owner-only', x_lock_reason: 'Approved baseline only' },
      },
      issues,
    );
    assert.equal(issues.length, 0);

    validateFrontmatterSchema(
      {
        id: 'note_bad-lock',
        type: 'note',
        relativePath: 'notes/note_bad-lock.md',
        frontmatter: { x_lock: 'admin', x_lock_reason: '' },
      },
      issues,
    );
    assert.equal(issues.length, 2);
    assert.match(issues[0].message, /x_lock must be one of/);
    assert.match(issues[1].message, /x_lock_reason must be a non-empty string/);
  });
});
