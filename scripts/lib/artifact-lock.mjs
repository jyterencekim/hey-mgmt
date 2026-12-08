import { ARTIFACT_LOCK_VALUES } from './frontmatter-schema.mjs';
import { isSystemMember, resolveMemberAlias } from './members.mjs';

/**
 * Read explicit opt-in lock metadata from an artifact's frontmatter.
 * Artifacts are public goods by default; locks apply only when explicitly set.
 */
export function getArtifactLock(artifact) {
  const fm = artifact?.frontmatter ?? {};
  return {
    mode: fm.x_lock ?? null,
    reason: fm.x_lock_reason ?? null,
  };
}

/**
 * Enforce explicit opt-in artifact locks (`x_lock: owner-only | human-only`).
 * Unlocked artifacts return `{ ok: true, locked: false }` for any actor.
 */
export function assertArtifactUnlockedForActor(repoRoot, artifact, { actor = null } = {}) {
  const { mode: lock, reason } = getArtifactLock(artifact);
  if (!lock) {
    return { ok: true, locked: false };
  }

  if (typeof lock !== 'string' || !ARTIFACT_LOCK_VALUES.has(lock)) {
    throw new Error(
      `Artifact '${artifact?.id ?? 'unknown'}' has invalid x_lock '${String(lock)}'. Valid: ${[...ARTIFACT_LOCK_VALUES].join(', ')}.`,
    );
  }

  const rawActor = String(actor ?? process.env.MEMBER ?? 'agent').trim();
  const resolvedActor = rawActor ? resolveMemberAlias(repoRoot, rawActor) : '';
  const reasonSuffix = reason ? ` (${reason})` : '';
  const artifactId = artifact?.id ?? 'unknown';

  if (lock === 'human-only') {
    if (!resolvedActor || isSystemMember(repoRoot, resolvedActor)) {
      throw new Error(
        `Artifact '${artifactId}' has explicit lock x_lock: human-only${reasonSuffix}. ` +
          `System/automated actor '${rawActor || 'unknown'}' cannot modify it directly; pass an explicit human --by <member> after human confirmation.`,
      );
    }
    return { ok: true, locked: true, mode: lock, actor: resolvedActor };
  }

  if (lock === 'owner-only') {
    const fm = artifact?.frontmatter ?? {};
    const rawOwners = [
      ...(fm.owner ? [fm.owner] : []),
      ...(Array.isArray(fm.owners) ? fm.owners : []),
    ];
    const allowedOwners = new Set();
    for (const rawOwner of rawOwners) {
      const clean = String(rawOwner ?? '').trim();
      if (!clean) continue;
      const resolvedOwner = resolveMemberAlias(repoRoot, clean);
      if (resolvedOwner && !isSystemMember(repoRoot, resolvedOwner)) {
        allowedOwners.add(resolvedOwner);
      }
    }

    if (!resolvedActor || isSystemMember(repoRoot, resolvedActor) || !allowedOwners.has(resolvedActor)) {
      throw new Error(
        `Artifact '${artifactId}' has explicit lock x_lock: owner-only (owner: ${[...allowedOwners].join(', ') || 'unset'})${reasonSuffix}. ` +
          `Actor '${rawActor || 'unknown'}' cannot modify it directly; send a proposal via ./hey inbox send or ask the owner to unlock.`,
      );
    }
    return { ok: true, locked: true, mode: lock, actor: resolvedActor };
  }

  return { ok: true, locked: true, mode: lock, actor: resolvedActor };
}
