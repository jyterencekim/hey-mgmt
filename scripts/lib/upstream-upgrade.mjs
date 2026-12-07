import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { buildCatalogDatabase } from './catalog-db.mjs';
import { readTeamSetupStamp, writeTeamSetupStamp } from './desk-setup.mjs';
import { buildIndexes, validateRepository } from './indexer.mjs';

const ENGINE_EXACT_PATHS = new Set([
  'hey',
  'package.json',
  '.env.example',
  '.nvmrc',
  '.gitattributes',
  '.gitignore',
  'AGENTS.md',
  'BOOTSTRAP.md',
  'CLAUDE.md',
  'GEMINI.md',
  'ARCHITECTURE.md',
  'WORKFLOW.md',
]);

const ENGINE_PREFIXES = [
  'scripts/',
  'skills/',
  '.agents/',
  '.claude/',
  '.githooks/',
  '.github/',
  'apps/api/',
  'apps/board/',
  'docs/',
  'workspace/system/',
];

const PROTECTED_PREFIXES = [
  'content/',
  'index/',
  '.hey/',
  '.kg/',
  '.runtime/',
  'tmp/',
  '.omc/',
  'docs/references/',
  'workspace/system/config/',
  'workspace/system/knowledge/',
  'workspace/system/observations/',
  'workspace/system/proposals/',
];

const PROTECTED_EXACT_PATHS = new Set([
  'README.md',
  'SOUL.md',
  'node_modules',
  'apps/api/node_modules',
  'apps/board/node_modules',
  'workspace/system/profile.md',
  'workspace/system/external-activity-runtime/.env',
]);

export function normalizeRepoRelPath(relPath) {
  return String(relPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

/**
 * Determine whether a repository-relative path belongs to the shared
 * hey-mgmt engine (true) or team-owned content/config/derived state (false).
 */
export function isEngineManagedPath(relPath) {
  const p = normalizeRepoRelPath(relPath);
  if (!p) return false;

  if (PROTECTED_EXACT_PATHS.has(p)) return false;
  if (p === '.env' || (p.startsWith('.env.') && p !== '.env.example')) return false;
  if (/^(?:apps\/[^/]+\/)?(?:node_modules|dist|\.astro)(?:\/|$)/.test(p)) return false;
  if (/^workspace\/[^/]+\/(?:config|knowledge|observations|proposals)(?:\/|$)/.test(p)) {
    return false;
  }
  if (/^workspace\/[^/]+\/external-activity-runtime\/\.env/.test(p) && !p.endsWith('/.env.example')) {
    return false;
  }
  for (const prefix of PROTECTED_PREFIXES) {
    if (p.startsWith(prefix)) return false;
  }

  if (ENGINE_EXACT_PATHS.has(p)) return true;
  for (const prefix of ENGINE_PREFIXES) {
    if (p.startsWith(prefix)) return true;
  }
  return false;
}

/**
 * Merge upstream .gitignore rules with any custom non-comment team ignore lines.
 */
export function mergeGitignoreContent(localText, upstreamText) {
  const upstreamLines = String(upstreamText ?? '').split(/\r?\n/);
  const existing = new Set(
    upstreamLines
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#')),
  );

  const isCovered = (rule) => {
    if (existing.has(rule)) return true;
    const stripped = rule.replace(/\/+$/, '');
    if (stripped && existing.has(stripped)) return true;
    return false;
  };

  const extra = [];
  for (const rawLine of String(localText ?? '').split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (!isCovered(trimmed)) {
      extra.push(trimmed);
      existing.add(trimmed);
    }
  }

  const base = upstreamLines.join('\n').replace(/\n+$/, '');
  if (extra.length === 0) return `${base}\n`;
  return `${base}\n\n# Team-specific ignores\n${extra.join('\n')}\n`;
}

/**
 * Merge upstream package.json engine metadata/scripts/dependencies while
 * preserving a customized team package name and any extra team dependencies.
 */
export function mergePackageJsonContent(localRaw, upstreamRaw) {
  const local = JSON.parse(String(localRaw || '{}'));
  const upstream = JSON.parse(String(upstreamRaw || '{}'));
  const merged = { ...upstream };

  if (local.name && local.name !== 'hey-mgmt') {
    merged.name = local.name;
  }
  if (local.dependencies && typeof local.dependencies === 'object') {
    const extraDeps = {};
    for (const [k, v] of Object.entries(local.dependencies)) {
      if (!Object.prototype.hasOwnProperty.call(upstream.dependencies ?? {}, k)) {
        extraDeps[k] = v;
      }
    }
    if (Object.keys(extraDeps).length > 0) {
      merged.dependencies = { ...(upstream.dependencies ?? {}), ...extraDeps };
    }
  }
  if (local.devDependencies && typeof local.devDependencies === 'object') {
    const extraDevDeps = {};
    for (const [k, v] of Object.entries(local.devDependencies)) {
      if (!Object.prototype.hasOwnProperty.call(upstream.devDependencies ?? {}, k)) {
        extraDevDeps[k] = v;
      }
    }
    if (Object.keys(extraDevDeps).length > 0) {
      merged.devDependencies = { ...(upstream.devDependencies ?? {}), ...extraDevDeps };
    }
  }

  return `${JSON.stringify(merged, null, 2)}\n`;
}

function runGit(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
}

function tryRunGit(repoRoot, args) {
  try {
    return { ok: true, output: runGit(repoRoot, args) };
  } catch (error) {
    return {
      ok: false,
      output: String(error?.stderr || error?.stdout || error?.message || '').trim(),
    };
  }
}

function parseLsTreeMap(repoRoot, ref) {
  const out = runGit(repoRoot, ['ls-tree', '-r', '-z', ref]);
  const map = new Map();
  for (const record of out.split('\0')) {
    if (!record) continue;
    const tabIdx = record.indexOf('\t');
    if (tabIdx <= 0) continue;
    const meta = record.slice(0, tabIdx).split(/\s+/);
    const sha = meta[2];
    const path = normalizeRepoRelPath(record.slice(tabIdx + 1));
    if (isEngineManagedPath(path)) {
      map.set(path, sha);
    }
  }
  return map;
}

function readPackageVersions(rawText) {
  try {
    const parsed = JSON.parse(rawText);
    return {
      hey: String(parsed.version ?? '0.0.0'),
      skills: String(parsed.skillsVersion ?? '0.0.0'),
      dependencies: parsed.dependencies ?? {},
      devDependencies: parsed.devDependencies ?? {},
    };
  } catch {
    return { hey: '0.0.0', skills: '0.0.0', dependencies: {}, devDependencies: {} };
  }
}

function isTeamOwnedCustomSkill(root, relPath, upstreamTree) {
  const m = relPath.match(/^(?:skills|\.agents\/skills)\/([^/]+)(?:\/|$)/);
  if (!m) return false;
  const slug = m[1];
  for (const upPath of upstreamTree.keys()) {
    if (upPath.startsWith(`skills/${slug}/`) || upPath === `.agents/skills/${slug}`) {
      return false;
    }
  }
  const skillMd = resolve(root, 'skills', slug, 'SKILL.md');
  if (!existsSync(skillMd)) return false;
  const raw = readFileSync(skillMd, 'utf8');
  const fm = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!fm) return false;
  const ownerMatch = fm[1].match(/^owner:\s*(.+)$/m);
  const owner = ownerMatch?.[1]?.trim().replace(/^['"]|['"]$/g, '') ?? '';
  return Boolean(owner && owner !== 'team');
}

function parsePorcelainPaths(statusOut) {
  const paths = [];
  for (const line of String(statusOut ?? '').split(/\r?\n/)) {
    if (!line || line.length < 4) continue;
    let rel = line.slice(3).trim();
    const arrow = rel.indexOf(' -> ');
    if (arrow >= 0) rel = rel.slice(arrow + 4).trim();
    if (rel.startsWith('"') && rel.endsWith('"')) {
      rel = rel.slice(1, -1);
    }
    if (rel) paths.push(normalizeRepoRelPath(rel));
  }
  return paths;
}

export function syncUpstreamEngine(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!existsSync(resolve(root, '.git'))) {
    throw new Error(`Not a git repository: ${root}`);
  }

  const upstream = String(options.upstream ?? 'upstream').trim() || 'upstream';
  const branch = String(options.branch ?? 'main').trim() || 'main';
  const doFetch = options.fetch !== false;
  const dryRun = Boolean(options.dryRun);
  const install = Boolean(options.install);
  const rebuild = options.rebuild !== false;

  const remoteProbe = tryRunGit(root, ['remote', 'get-url', upstream]);
  if (!remoteProbe.ok) {
    throw new Error(
      `Remote '${upstream}' is not configured. Run './hey setup rehome' or 'git remote add ${upstream} https://github.com/jyterencekim/hey-mgmt.git' first.`,
    );
  }

  const dirtyStatus = runGit(root, ['status', '--porcelain']);
  const dirtyEnginePaths = parsePorcelainPaths(dirtyStatus).filter((p) => isEngineManagedPath(p));
  if (dirtyEnginePaths.length > 0) {
    throw new Error(
      `Uncommitted local changes in engine-managed files would be overwritten: ${dirtyEnginePaths.join(', ')}. Commit or stash them before running '--from-upstream'.`,
    );
  }

  if (doFetch) {
    runGit(root, ['fetch', '--quiet', upstream, branch]);
  }

  const upstreamRef = `${upstream}/${branch}`;
  const refProbe = tryRunGit(root, ['rev-parse', '--verify', upstreamRef]);
  if (!refProbe.ok) {
    throw new Error(`Upstream ref '${upstreamRef}' not found. Run 'git fetch ${upstream} ${branch}' or omit '--no-fetch'.`);
  }
  const upstreamCommit = runGit(root, ['rev-parse', '--short', upstreamRef]).trim();

  const localPkgRaw = existsSync(resolve(root, 'package.json'))
    ? readFileSync(resolve(root, 'package.json'), 'utf8')
    : '{}';
  const upstreamPkgRaw = runGit(root, ['show', `${upstreamRef}:package.json`]);
  const localPkg = readPackageVersions(localPkgRaw);
  const upstreamPkg = readPackageVersions(upstreamPkgRaw);
  const dependenciesChanged =
    JSON.stringify(localPkg.dependencies) !== JSON.stringify(upstreamPkg.dependencies) ||
    JSON.stringify(localPkg.devDependencies) !== JSON.stringify(upstreamPkg.devDependencies);

  const headTree = parseLsTreeMap(root, 'HEAD');
  const upstreamTree = parseLsTreeMap(root, upstreamRef);

  const added = [];
  const modified = [];
  const deleted = [];

  for (const [path, upSha] of upstreamTree.entries()) {
    const headSha = headTree.get(path);
    if (!headSha) {
      added.push(path);
    } else if (headSha !== upSha || !existsSync(resolve(root, path))) {
      modified.push(path);
    }
  }
  for (const path of headTree.keys()) {
    if (!upstreamTree.has(path) && !isTeamOwnedCustomSkill(root, path, upstreamTree)) {
      deleted.push(path);
    }
  }

  added.sort();
  modified.sort();
  deleted.sort();

  const localVersions = { hey: localPkg.hey, skills: localPkg.skills };
  const upstreamVersions = { hey: upstreamPkg.hey, skills: upstreamPkg.skills };

  if (dryRun) {
    return {
      ok: true,
      dry_run: true,
      upstream_ref: upstreamRef,
      upstream_commit: upstreamCommit,
      local_versions: localVersions,
      upstream_versions: upstreamVersions,
      changes: { added, modified, deleted },
      dependencies_changed: dependenciesChanged,
    };
  }

  const localGitignoreRaw = existsSync(resolve(root, '.gitignore'))
    ? readFileSync(resolve(root, '.gitignore'), 'utf8')
    : '';
  const toCheckout = [...added, ...modified];

  for (const delPath of deleted) {
    rmSync(resolve(root, delPath), { recursive: true, force: true });
  }
  // If .claude/skills was previously a directory of symlinks and upstream now ships it as a symlink,
  // ensure any leftover directory at .claude/skills is removed before git checkout.
  if (toCheckout.includes('.claude/skills') && existsSync(resolve(root, '.claude', 'skills'))) {
    rmSync(resolve(root, '.claude', 'skills'), { recursive: true, force: true });
  }

  if (toCheckout.length > 0) {
    const chunkSize = 200;
    for (let i = 0; i < toCheckout.length; i += chunkSize) {
      const chunk = toCheckout.slice(i, i + chunkSize);
      runGit(root, ['checkout', upstreamRef, '--', ...chunk]);
    }
  }

  if (toCheckout.includes('.gitignore')) {
    const upGitignore = runGit(root, ['show', `${upstreamRef}:.gitignore`]);
    writeFileSync(resolve(root, '.gitignore'), mergeGitignoreContent(localGitignoreRaw, upGitignore), 'utf8');
  }
  if (toCheckout.includes('package.json')) {
    writeFileSync(resolve(root, 'package.json'), mergePackageJsonContent(localPkgRaw, upstreamPkgRaw), 'utf8');
  }

  const allTouched = [...toCheckout, ...deleted];
  if (allTouched.length > 0) {
    const chunkSize = 200;
    for (let i = 0; i < allTouched.length; i += chunkSize) {
      const chunk = allTouched.slice(i, i + chunkSize);
      tryRunGit(root, ['reset', '--quiet', 'HEAD', '--', ...chunk]);
    }
  }

  if (readTeamSetupStamp(root)) {
    writeTeamSetupStamp(root, {
      template_version: upstreamVersions.hey,
      skills_version: upstreamVersions.skills,
      last_upgraded_at: new Date().toISOString(),
      last_upgraded_commit: upstreamCommit,
    });
  }

  if (install && dependenciesChanged) {
    execFileSync('pnpm', ['install'], { cwd: root, stdio: 'inherit' });
  }

  if (rebuild) {
    buildIndexes(root);
    buildCatalogDatabase(root);
    const kgScript = resolve(root, 'scripts', 'kg.mjs');
    if (existsSync(kgScript)) {
      execFileSync(process.execPath, [kgScript, 'build'], {
        cwd: root,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    }
  }

  const validation = validateRepository(root);
  const errors = validation.report.issues.filter((i) => i.level === 'error').length;
  const warnings = validation.report.issues.filter((i) => i.level === 'warning').length;

  return {
    ok: errors === 0,
    dry_run: false,
    upstream_ref: upstreamRef,
    upstream_commit: upstreamCommit,
    local_versions: localVersions,
    upstream_versions: upstreamVersions,
    changes: { added, modified, deleted },
    dependencies_changed: dependenciesChanged,
    validation: { errors, warnings },
  };
}
