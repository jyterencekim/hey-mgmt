import { spawnSync } from 'node:child_process';
import { validateRepository } from '../indexer.mjs';

function runGit(repoRoot, args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `git ${args.join(' ')} failed`).trim());
  }
  return result.stdout.trim();
}

function hasMeetingSyncChanges(repoRoot, notificationPaths) {
  const result = spawnSync('git', ['status', '--short', '--', 'content', ...notificationPaths], {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || 'git status failed').trim());
  }
  return Boolean(result.stdout.trim());
}

function tryGit(repoRoot, args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
  });
  if (result.status !== 0) return null;
  return result.stdout.trim();
}

export function detectGitRemoteAndBranch(repoRoot) {
  const remoteUrl = tryGit(repoRoot, ['remote', 'get-url', 'origin']);
  const hasOrigin = Boolean(remoteUrl);

  const head = tryGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const currentBranch = head && head !== 'HEAD' ? head : '';

  if (!hasOrigin) {
    return { hasOrigin: false, remote: null, branch: currentBranch || 'main' };
  }

  const sym = tryGit(repoRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  const branch = (sym ? sym.replace(/^origin\//, '').trim() : '') || currentBranch || 'main';
  return { hasOrigin: true, remote: 'origin', branch };
}

export function prepareMeetingGitSync({ repoRoot }) {
  const { hasOrigin } = detectGitRemoteAndBranch(repoRoot);
  if (!hasOrigin) return;
  runGit(repoRoot, ['pull', '--rebase', '--autostash']);
}

export function finalizeMeetingGitSync({ repoRoot, commitLabel, notificationPaths = [] }) {
  const validation = validateRepository(repoRoot);
  if (!validation.report.ok) {
    throw new Error(`Validation failed: ${validation.report.issues.map((issue) => issue.message).join('; ')}`);
  }

  if (!hasMeetingSyncChanges(repoRoot, notificationPaths)) {
    return { changed: false, committed: false, pushed: false };
  }

  runGit(repoRoot, ['add', 'content', ...notificationPaths]);
  runGit(repoRoot, ['commit', '-m', commitLabel]);
  const { hasOrigin } = detectGitRemoteAndBranch(repoRoot);
  if (!hasOrigin) {
    return { changed: true, committed: true, pushed: false };
  }
  runGit(repoRoot, ['push']);
  return { changed: true, committed: true, pushed: true };
}

export function runMeetingGitSync({ repoRoot, commitLabel }) {
  prepareMeetingGitSync({ repoRoot });
  return finalizeMeetingGitSync({ repoRoot, commitLabel });
}
