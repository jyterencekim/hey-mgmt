// Repo capability registry — desired-state, idempotent, per-developer.
//
// `hey upgrade` ensures each capability is present and current. This is NOT a
// migration ledger: every capability's state is read from the machine via its
// check(), so capabilities self-heal if their artifacts are removed (clear
// ~/.cache/qmd → next upgrade re-offers semantic search). Version labels are
// human-facing changelog markers, not run-once gates.
//
// Scope is repo-wide, not hey-internal: a capability may touch dependencies,
// git config, derived indexes, optional backends, frontends, etc.
//
// See decision_adr-repo-wide-capability-upgra.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { isQmdInstalled, isQmdIndexBuilt, preflightQmd, buildQmdIndex } from './qmd-backend.mjs';
import { scanEncodedStatus } from './intelligence/lib/encoded-schema.mjs';

// Bump when a new capability ships. Each capability carries its own `version`
// (the release it landed in); this is the latest the checkout knows about.
export const CAPABILITIES_VERSION = 5;

// Human-facing "what's new", newest last. Printed by `hey upgrade --changelog`.
export const CHANGELOG = [
  { version: 1, items: ['Core checkout: Node dependencies, shared git hooks, derived index + catalog DB.'] },
  { version: 2, items: ['Local semantic search (qmd) — optional, prompted on upgrade.'] },
  { version: 3, items: ['Tooling-currency check: compares local hey CLI + skills versions against origin/main and nudges to pull.'] },
  { version: 4, items: ['Knowledge graph — integrated into mgmt; builds local SQLite projection (.kg/graph.sqlite); powers hey graph and procedure checks.'] },
  { version: 5, items: ['Self-contained mgmt Knowledge Graph v3 over artifacts, skills, vocab, questions, tacit, memories, and system activity; integrated into hey validate, index build, retrieval, deps, and board /graph.'] },
];

// Each capability:
//   id        short stable key, also the display label
//   title     one-line human description
//   version   the CAPABILITIES_VERSION it shipped in
//   kind      'core'       → auto-applied when missing
//             'optional'   → prompted before applying (may be expensive)
//             'diagnostic' → checked and reported, never auto-applied (interactive fix)
//   check(repoRoot) → { ok, detail }
//   apply(repoRoot, { log }) → applies the fix; may be async; may throw  (omit for diagnostic)
//   prompt    optional confirm text (optional kind)
//   hint      shown when not ok and not auto-applied
const gitConfig = (repoRoot, key) => {
  try { return execFileSync('git', ['config', '--get', key], { cwd: repoRoot, encoding: 'utf8' }).trim(); }
  catch { return ''; }
};

// Repo tooling versions live in package.json: `version` is the hey CLI version,
// `skillsVersion` is the Claude skills/commands version. They are the source of
// truth for "is my checkout's tooling current" — bump them when the respective
// part changes. `ref` reads from a git ref (e.g. 'origin/main'); omit for the
// working tree. Returns null when unavailable.
function toolingVersions(repoRoot, ref) {
  try {
    const raw = ref
      ? execFileSync('git', ['show', `${ref}:package.json`], { cwd: repoRoot, encoding: 'utf8' })
      : readFileSync(resolve(repoRoot, 'package.json'), 'utf8');
    const pkg = JSON.parse(raw);
    return { hey: String(pkg.version ?? '0.0.0'), skills: String(pkg.skillsVersion ?? '0.0.0') };
  } catch {
    return null;
  }
}

// Dotted-numeric compare: <0 if a<b, 0 equal, >0 if a>b. Non-numeric parts → 0.
export function cmpVersion(a, b) {
  const pa = String(a).split('.');
  const pb = String(b).split('.');
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (parseInt(pa[i], 10) || 0) - (parseInt(pb[i], 10) || 0);
    if (d !== 0) return d;
  }
  return 0;
}

// The knowledge graph projection lives internally in .kg/graph.sqlite (built via
// ./hey graph build or ./hey index build, see decision_adr-mgmt-self-contained-knowledge-graph).
export function intelligenceStatus(repoRoot) {
  const internalDb = resolve(repoRoot, '.kg/graph.sqlite');
  if (existsSync(internalDb)) {
    const built = statSync(internalDb).mtime.toISOString().slice(0, 16).replace('T', ' ');
    if (existsSync(resolve(repoRoot, 'index/kg-encoded'))) {
      const enc = scanEncodedStatus(repoRoot, {});
      const bad = enc.missing.length + enc.stale.length + enc.invalid.length + enc.orphans.length;
      if (bad > 0) {
        return {
          ok: false,
          detail: `built ${built}Z, but kg-encoded has ${enc.missing.length} missing, ${enc.stale.length} stale, ${enc.invalid.length} invalid, ${enc.orphans.length} orphan (run ./hey graph pending)`,
          dir: repoRoot,
          missing: 'encoded',
        };
      }
      return {
        ok: true,
        detail: `built ${built}Z (internal, encoded ${enc.fresh.length}/${enc.targets.length} fresh)`,
        dir: repoRoot,
        missing: null,
      };
    }
    return { ok: true, detail: `built ${built}Z (internal)`, dir: repoRoot, missing: null };
  }
  return { ok: false, detail: 'not built (.kg/graph.sqlite missing)', dir: repoRoot, missing: 'build' };
}

export const CAPABILITIES = [
  {
    id: 'dependencies',
    title: 'Node dependencies installed',
    version: 1,
    kind: 'core',
    check(repoRoot) {
      return existsSync(resolve(repoRoot, 'node_modules'))
        ? { ok: true, detail: 'installed' }
        : { ok: false, detail: 'node_modules missing' };
    },
    apply(repoRoot, { log }) {
      log('pnpm install');
      execFileSync('pnpm', ['install'], { cwd: repoRoot, stdio: 'inherit' });
    },
  },
  {
    id: 'git-hooks',
    title: 'Shared git hooks configured',
    version: 1,
    kind: 'core',
    check(repoRoot) {
      const path = gitConfig(repoRoot, 'core.hooksPath');
      const preCommit = existsSync(resolve(repoRoot, '.githooks', 'pre-commit'));
      const prePush = existsSync(resolve(repoRoot, '.githooks', 'pre-push'));
      return path === '.githooks' && preCommit && prePush
        ? { ok: true, detail: 'core.hooksPath = .githooks (pre-commit + pre-push)' }
        : { ok: false, detail: path ? `core.hooksPath = ${path}` : 'core.hooksPath unset' };
    },
    apply(repoRoot, { log }) {
      log('git config core.hooksPath .githooks');
      execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: repoRoot });
    },
  },
  {
    id: 'derived-index',
    title: 'Derived index + catalog DB built',
    version: 1,
    kind: 'core',
    check(repoRoot) {
      const manifest = existsSync(resolve(repoRoot, 'index/manifest.jsonl'));
      const catalog = existsSync(resolve(repoRoot, '.hey/catalog.sqlite'));
      if (manifest && catalog) return { ok: true, detail: 'index + catalog built' };
      const missing = [!manifest && 'index/manifest.jsonl', !catalog && '.hey/catalog.sqlite'].filter(Boolean);
      return { ok: false, detail: `missing ${missing.join(', ')}` };
    },
    async apply(repoRoot, { log }) {
      const { buildIndexes } = await import('./indexer.mjs');
      const { buildCatalogDatabase } = await import('./catalog-db.mjs');
      log('building index + catalog DB');
      buildIndexes(repoRoot);
      buildCatalogDatabase(repoRoot);
    },
  },
  {
    id: 'env',
    title: 'Member identity configured (.env)',
    version: 1,
    kind: 'diagnostic',
    hint: 'run /setup to configure MEMBER and LANGUAGE',
    check(repoRoot) {
      const p = resolve(repoRoot, '.env');
      if (!existsSync(p)) return { ok: false, detail: '.env missing' };
      const txt = readFileSync(p, 'utf8');
      const ok = /^\s*MEMBER\s*=\s*\S+/m.test(txt) && !/^\s*MEMBER\s*=\s*your-name\s*$/m.test(txt);
      return ok ? { ok: true, detail: 'MEMBER set' } : { ok: false, detail: 'MEMBER not set' };
    },
  },
  {
    id: 'semantic-search',
    title: 'Local semantic search (qmd) — recommended for natural-language search & deps check',
    version: 2,
    kind: 'optional',
    prompt: 'Enable local semantic search (qmd)? Recommended for natural-language search and deps check. One-time ~318MB model download + (macOS) `brew install sqlite`.',
    hint: 'enable later with `./hey index build --qmd` or `./hey upgrade --with-optional`',
    check(repoRoot) {
      return isQmdInstalled(repoRoot) && isQmdIndexBuilt(repoRoot)
        ? { ok: true, detail: 'enabled' }
        : { ok: false, detail: 'not enabled (search falls back to lexical)' };
    },
    async apply(repoRoot, { log }) {
      const pf = preflightQmd();
      if (!pf.ok) throw new Error(`cannot enable semantic search:\n        - ${pf.problems.join('\n        - ')}`);
      await buildQmdIndex(repoRoot, { log });
    },
  },
  {
    id: 'intelligence-graph',
    title: 'Knowledge graph projection (.kg/graph.sqlite: built via ./hey graph build)',
    version: 5,
    kind: 'optional',
    prompt: 'Set up the knowledge graph? builds .kg/graph.sqlite (<1s) for graph exploration, procedure guidance, and export.',
    hint: 'enable later with `./hey graph build` or `./hey upgrade --with-optional`',
    check(repoRoot) {
      const { ok, detail } = intelligenceStatus(repoRoot);
      return { ok, detail };
    },
    apply(repoRoot, { log }) {
      log('node scripts/kg.mjs build');
      execFileSync(process.execPath, ['scripts/kg.mjs', 'build'], { cwd: repoRoot, stdio: 'inherit' });
    },
  },
  {
    id: 'tooling-current',
    title: 'Repo tooling current with main (hey CLI + skills versions)',
    version: 3,
    kind: 'diagnostic',
    hint: 'git pull to update the hey CLI, skills/commands, and hooks',
    check(repoRoot) {
      const local = toolingVersions(repoRoot, '');
      if (!local) return { ok: true, detail: 'version unknown (no package.json)' };

      // Best-effort refresh so the comparison is fresh; never fatal (offline ok).
      let online = true;
      try { execFileSync('git', ['fetch', '--quiet', 'origin', 'main'], { cwd: repoRoot, stdio: 'ignore' }); }
      catch { online = false; }
      const note = online ? '' : ' (offline; based on last fetch)';

      const remote = toolingVersions(repoRoot, 'origin/main');
      const vstr = `hey v${local.hey}, skills v${local.skills}`;

      const upstreamUrl = gitConfig(repoRoot, 'remote.upstream.url');
      let upstreamAheadNote = '';
      if (upstreamUrl) {
        try { execFileSync('git', ['fetch', '--quiet', 'upstream', 'main'], { cwd: repoRoot, stdio: 'ignore' }); }
        catch { /* offline ok */ }
        const up = toolingVersions(repoRoot, 'upstream/main');
        if (up && (cmpVersion(local.hey, up.hey) < 0 || cmpVersion(local.skills, up.skills) < 0)) {
          upstreamAheadNote = ` — upstream template has hey v${up.hey}, skills v${up.skills} (run \`./hey upgrade --from-upstream\`)`;
        }
      }

      if (!remote) {
        if (upstreamAheadNote) return { ok: false, detail: `${vstr}${upstreamAheadNote}` };
        return { ok: true, detail: `${vstr} (no origin/main to compare)${note}` };
      }

      const heyBehind = cmpVersion(local.hey, remote.hey) < 0;
      const skillsBehind = cmpVersion(local.skills, remote.skills) < 0;
      let behind = 0;
      try { behind = Number(execFileSync('git', ['rev-list', '--count', 'HEAD..origin/main'], { cwd: repoRoot, encoding: 'utf8' }).trim()) || 0; }
      catch { /* ignore */ }

      if (heyBehind || skillsBehind) {
        const parts = [
          heyBehind ? `hey v${local.hey} < main v${remote.hey}` : `hey v${local.hey}`,
          skillsBehind ? `skills v${local.skills} < main v${remote.skills}` : `skills v${local.skills}`,
        ];
        return { ok: false, detail: `${parts.join(', ')}${behind ? ` — ${behind} commits behind` : ''}${note}${upstreamAheadNote}` };
      }
      if (upstreamAheadNote) {
        return { ok: false, detail: `${vstr}${upstreamAheadNote}` };
      }
      if (behind) return { ok: true, detail: `${vstr} — current tooling; ${behind} commits behind (content)${note}` };
      return { ok: true, detail: `${vstr} — up to date with main${note}` };
    },
  },
];
