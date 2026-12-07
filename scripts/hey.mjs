#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { Command } from 'commander';
import chokidar from 'chokidar';
import { buildIndexes, loadManifest, manifestNeedsBuild, validateRepository } from './lib/indexer.mjs';
import { compileContextPack, searchRepositoryAdaptive, searchUnified } from './lib/retrieval.mjs';
import { scaffoldTaskFile, scaffoldArtifact } from './lib/scaffold.mjs';
import { MarkdownTracker } from './lib/tracker.mjs';
import { WorkflowLoader } from './lib/workflow-loader.mjs';
import { WorkspaceManager } from './lib/workspace-mgr.mjs';
import { parseExtraFields } from './lib/field-parser.mjs';
import { parseArtifact, writeArtifact } from './lib/content-io.mjs';
import { acknowledgeInboxItem, captureInboxItem, sendInboxItem, listInboxItems, getInboxItem, discardInboxItem, promoteInboxItem, replyToInboxItem } from './lib/inbox.mjs';
import { currentIteration } from './lib/iteration.mjs';
import { validatePlannedDate } from './lib/task-plan.mjs';
import { TASK_STATUS_VALUES } from './lib/frontmatter-schema.mjs';
import * as loopHealth from './lib/loop-health.mjs';
import { applyCarryPlan, buildCarryPlan, formatCarryPlan } from './lib/iteration-carry.mjs';
import { buildHygieneReport, formatHygieneReport } from './lib/hygiene.mjs';
import { buildProductInitiativeReport, formatProductInitiativeReport, kickoffInitiative, sendProductGapAlerts } from './lib/product-initiative.mjs';
import { buildLoopBoard, buildLoopBrief, buildLoopHorizon, formatLoopBoard, formatLoopBrief, formatLoopHorizon } from './lib/loop-control.mjs';
import { buildLoopDigest, formatLoopDigest, recordLoopDigest } from './lib/loop-digest.mjs';
import { applyLogScaffold, buildLogScaffold, renderScaffoldSection } from './lib/log-scaffold.mjs';
import { buildIterationPrepackage, formatIterationPrepackage } from './lib/iteration-prepackage.mjs';
import { buildPrCheck, formatPrCheck } from './lib/pr-status.mjs';
import { compileMissionBrief, renderMissionMarkdown, writeMissionPack } from './lib/mission.mjs';
import { formatScheduledActionPackets, listScheduledActionPackets } from './lib/scheduled-packets.mjs';
import { listRunAttempts } from './lib/work-runs.mjs';
import { compactLogs, listMembers, logStats } from './lib/log-compact.mjs';
import { enrichReposVocab, formatReposList, formatSituationResolution, formatSituationsList, loadReposVocab, resolveSituations } from './lib/repos.mjs';
import { pollSource, prepareCandidates, finalizeCandidatesFromAgent, getActivityCandidates, approveActivityCandidate, rejectActivityCandidateById } from './lib/activity-runner.mjs';
import { loadFocusEvents, reconcileLifecycleEvent } from './lib/focus-events.mjs';
import { resolveFocusBreadth, setMemberFocusBreadth } from './lib/members.mjs';
import { reduceFoldDefinitions, suggestFolds } from './lib/focus-fold.mjs';
import {
  buildBothPlanesFocusView,
  buildWhereAmI,
  formatFocusLog,
  formatFocusSuggest,
  formatWhereAmI,
  runFocusAscend,
  runFocusBridge,
  runFocusDive,
  runFocusFold,
  runFocusPark,
  runFocusPin,
  runFocusPlane,
  runFocusReset,
  runFocusSwap,
  runFocusUnfold,
} from './lib/focus-locus.mjs';
import { validateSkillsRegistry } from './lib/tacit.mjs';
import { resolveMemberAlias, resolveSystemMember, resolveSystemWorkspaceDir } from './lib/members.mjs';

// Load .env files for member identity and external integration credentials
for (const envPath of [
  resolve(import.meta.dirname, '..', '.env'),
  resolveSystemWorkspaceDir(resolve(import.meta.dirname, '..'), 'external-activity-runtime', '.env'),
]) {
  if (existsSync(envPath)) {
    const envContent = readFileSync(envPath, 'utf8');
    for (const line of envContent.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eqIdx = trimmed.indexOf('=');
      if (eqIdx > 0) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim();
        if (!process.env[key]) process.env[key] = val;
      }
    }
  }
}

function detectRepoRoot() {
  const envRoot = process.env.HEY_REPO_ROOT;
  if (envRoot) {
    return resolve(envRoot);
  }

  let dir = resolve(process.cwd());
  while (true) {
    if (existsSync(resolve(dir, 'content')) && existsSync(resolve(dir, '.git'))) {
      return dir;
    }
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }

  return resolve(process.cwd());
}

/**
 * Loop-health banner, printed after the issue list and never folded into it.
 *
 * It rides `validate` because `validate` already runs unattended on every file
 * write via hook — a stalled automation must not wait for someone to run a
 * checking command. It prints below the summary rather than as a warning
 * because the repo carries hundreds of pre-existing warnings, and a signal
 * buried among them is not a signal. It never changes the exit code: a stalled
 * cron is not a reason to block someone's edit.
 */
function printLoopHealth() {
  try {
    const { checkDigestHeartbeat, buildBacklogHealth, formatHealthBanner } = loopHealth;
    const banner = formatHealthBanner({
      heartbeat: checkDigestHeartbeat(repoRoot),
      health: buildBacklogHealth(repoRoot),
    });
    if (banner) console.log(`\n${banner}`);
  } catch {
    // Health is advisory. A missing index or members file must never turn a
    // validation run into a failure.
  }
}

function printValidation(report) {
  if (report.issues.length === 0) {
    console.log('Validation OK: no issues found.');
    printLoopHealth();
    return;
  }

  for (const issue of report.issues) {
    const prefix = issue.level === 'error' ? 'ERROR' : 'WARN';
    console.log(`${prefix} [${issue.id}] ${issue.path} - ${issue.message}`);
  }

  const errors = report.issues.filter((issue) => issue.level === 'error').length;
  const warnings = report.issues.filter((issue) => issue.level === 'warning').length;
  console.log(`\nSummary: ${errors} error(s), ${warnings} warning(s)`);
  printLoopHealth();
}

function runId() {
  const stamp = Date.now().toString(36).toUpperCase().padStart(10, '0').slice(-10);
  const tail = Math.random().toString(36).slice(2, 10).toUpperCase();
  return `run_${stamp}${tail}`;
}

function collect(value, previous) {
  return [...(previous ?? []), value];
}

const repoRoot = detectRepoRoot();

function ensureManifestFreshForRead(label) {
  if (!manifestNeedsBuild(repoRoot)) return;
  try {
    buildIndexes(repoRoot);
    console.error(`[${label}] auto-rebuilt: index`);
  } catch (error) {
    console.error(`[${label}] manifest rebuild skipped: ${error.message}. Falling back to existing index/manifest.jsonl. Run \`./hey validate\` for details.`);
  }
}

// hey CLI version — single source of truth is package.json `version`.
let heyVersion = '0.0.0';
try {
  heyVersion = JSON.parse(readFileSync(resolve(import.meta.dirname, '..', 'package.json'), 'utf8')).version || heyVersion;
} catch { /* fall back to placeholder if package.json is unreadable */ }

const program = new Command();
program.name('hey').description('Team OS CLI').version(heyVersion);

program
  .command('validate')
  .description('Validate markdown artifacts, IDs, relation targets, and policy checks')
  .option('--with-kg', 'Also validate Knowledge Graph adapters and consistency')
  .action(async (options) => {
    const result = validateRepository(repoRoot);
    printValidation(result.report);
    if (!result.report.ok) process.exitCode = 1;

    {
      const sr = validateSkillsRegistry(repoRoot);
      console.log(`skills-registry: ${sr.checked} owned skill(s) checked, ${sr.warnings.length} warning(s)`);
      for (const w of sr.warnings) console.log(w);
    }

    // Optional: Codex adapters (.agents/skills/*/SKILL.md) check if scripts/codex-skill-sync.py exists
    const codexSyncScript = resolve(repoRoot, 'scripts', 'codex-skill-sync.py');
    if (existsSync(codexSyncScript)) {
      const { spawnSync } = await import('node:child_process');
      const sync = spawnSync('python3', [codexSyncScript, '--check'], { encoding: 'utf8' });
      if (sync.error) {
        console.log(`codex-skill-sync: skipped (${sync.error.message})`);
      } else {
        process.stdout.write(sync.stdout || '');
        if (sync.status !== 0) process.exitCode = 1;
      }
    }

    if (options.withKg) {
      console.log('\n--- Knowledge Graph Validation ---');
      const { runKg } = await import('./kg.mjs');
      await runKg(['validate']);
    }
  });

program
  .command('upgrade')
  .description('Bring this checkout up to spec (idempotent, repo-wide). Auto-applies core capabilities; prompts before optional ones.')
  .option('--check', 'Report status only; make no changes (doctor mode)')
  .option('--yes', 'Non-interactive: auto-apply core, skip optional')
  .option('--with-optional', 'Also apply optional capabilities (e.g. semantic search) without prompting')
  .option('--changelog', 'Print the capability changelog and exit')
  .option('--from-upstream', 'Sync engine-managed paths (scripts, skills, hooks, docs, apps) from upstream template without touching content/ or workspace/')
  .option('--upstream <remote>', 'Upstream remote name for --from-upstream', 'upstream')
  .option('--branch <branch>', 'Upstream branch name for --from-upstream', 'main')
  .option('--dry-run', 'Preview --from-upstream engine changes without writing files')
  .option('--no-fetch', 'Skip git fetch before --from-upstream comparison/checkout')
  .option('--install', 'Run pnpm install automatically if --from-upstream updates dependencies')
  .option('--json', 'Output JSON (for --from-upstream)')
  .action(async (options) => {
    if (options.fromUpstream) {
      try {
        const { syncUpstreamEngine } = await import('./lib/upstream-upgrade.mjs');
        const result = syncUpstreamEngine(repoRoot, {
          upstream: options.upstream,
          branch: options.branch,
          fetch: options.fetch !== false,
          dryRun: Boolean(options.dryRun),
          install: Boolean(options.install),
        });
        if (options.json) {
          console.log(JSON.stringify(result, null, 2));
        } else {
          const verb = result.dry_run ? 'Upstream dry-run' : 'Upstream engine upgrade complete';
          console.log(`${verb} (${result.upstream_ref} @ ${result.upstream_commit})`);
          console.log(`  versions: hey v${result.local_versions.hey} -> v${result.upstream_versions.hey}, skills v${result.local_versions.skills} -> v${result.upstream_versions.skills}`);
          console.log(`  changes: +${result.changes.added.length} added, ~${result.changes.modified.length} modified, -${result.changes.deleted.length} deleted`);
          if (!result.dry_run && result.validation) {
            console.log(`  validation: ${result.validation.errors} error(s), ${result.validation.warnings} warning(s)`);
          }
          if (result.dependencies_changed && !options.install) {
            console.log('  note: package.json dependencies changed; run `pnpm install` before committing.');
          }
        }
        if (!result.ok) process.exitCode = 1;
      } catch (error) {
        console.error(`Upstream upgrade failed: ${error.message}`);
        process.exitCode = 1;
      }
      return;
    }

    const { CAPABILITIES, CAPABILITIES_VERSION, CHANGELOG } = await import('./lib/capabilities.mjs');

    if (options.changelog) {
      console.log(`Capability changelog (latest v${CAPABILITIES_VERSION})\n`);
      for (const entry of [...CHANGELOG].reverse()) {
        console.log(`v${entry.version}`);
        for (const item of entry.items) console.log(`  - ${item}`);
      }
      return;
    }

    const sym = { ok: '✓', warn: '⚠', off: '○', fail: '✗' };
    const line = (mark, cap, detail) => `  ${mark} ${cap.id.padEnd(18)} v${cap.version}  ${detail}`;

    let rl = null;
    const confirm = async (text) => {
      if (options.withOptional) return true;
      if (options.yes) return false;
      if (!input.isTTY) return false; // non-interactive without a TTY → don't apply optional
      rl ??= readline.createInterface({ input, output });
      const answer = (await rl.question(`${text} [y/N] `)).trim().toLowerCase();
      return answer === 'y' || answer === 'yes';
    };

    console.log(`Repo capabilities (v${CAPABILITIES_VERSION})\n`);
    const applied = [];
    const skipped = [];
    const failed = [];

    for (const cap of CAPABILITIES) {
      const status = cap.check(repoRoot);
      if (status.ok) {
        console.log(line(sym.ok, cap, status.detail));
        continue;
      }
      if (cap.kind === 'diagnostic') {
        console.log(line(sym.warn, cap, `${status.detail}${cap.hint ? ` — ${cap.hint}` : ''}`));
        continue;
      }
      if (options.check) {
        console.log(line(sym.off, cap, `${status.detail} (would ${cap.kind === 'core' ? 'apply' : 'offer'})`));
        continue;
      }

      let proceed = cap.kind === 'core';
      if (cap.kind === 'optional') {
        console.log(line(sym.off, cap, status.detail));
        proceed = await confirm(`      ${cap.prompt || 'Enable?'}`);
        if (!proceed) {
          skipped.push(cap.id);
          if (cap.hint) console.log(`      skipped — ${cap.hint}`);
          continue;
        }
      }

      try {
        console.log(`  … ${cap.id}: applying`);
        await cap.apply(repoRoot, { log: (m) => console.error(`      ${m}`) });
        const after = cap.check(repoRoot);
        console.log(line(after.ok ? sym.ok : sym.warn, cap, after.detail));
        applied.push(cap.id);
      } catch (error) {
        failed.push(cap.id);
        console.error(line(sym.fail, cap, error.message));
      }
    }

    if (rl) rl.close();
    const verb = options.check ? 'Check complete' : 'Upgrade complete';
    console.log(`\n${verb} — applied: ${applied.length}, skipped: ${skipped.length}, failed: ${failed.length}`);
    if (failed.length) process.exitCode = 1;
  });

program
  .command('new')
  .description('Create a new artifact (agent-friendly, non-interactive)')
  .requiredOption('--type <type>', 'Artifact type: task, decision, meeting, playbook, note, initiative (goal is human-set only)')
  .requiredOption('--title <title>', 'Artifact title')
  .option('--area <area>', 'Area name')
  .option('--owner <owner>', 'Owner')
  .option('--status <status>', 'Status (default: ready for task, active for other types)')
  .option('--priority <priority>', 'Priority (do, plan, routine, drop)')
  .option('--due <date>', 'Due date (YYYY-MM-DD)')
  .option('--iteration <iteration>', 'Iteration (e.g. 2026-W10)')
  .option('--field <fields...>', 'Extra fields as key=value pairs')
  .option('--workspace <member>', 'Create in member workspace')
  .action((options) => {
    const extraFields = parseExtraFields(options.field);

    if (options.area) extraFields.area = options.area;
    const resolvedOwner = options.owner || process.env.MEMBER;
    if (resolvedOwner) extraFields.owner = resolvedOwner;
    // A product initiative starts in `plan` and becomes `active` only through
    // `./hey initiative kickoff` (decision_adr-product-initiative-kickoff D2).
    const isProductInitiative = options.type === 'initiative' && extraFields.x_initiative_kind === 'product';
    const defaultStatus = options.type === 'task' ? 'ready' : isProductInitiative ? 'plan' : 'active';
    extraFields.status = options.status ?? defaultStatus;
    if (options.priority) extraFields.priority = options.priority;
    if (options.due) extraFields.due_date = options.due;
    if (options.iteration) extraFields.iteration = options.iteration;
    if (options.type === 'task' && !extraFields.iteration && ['ready', 'blocked', 'doing'].includes(extraFields.status)) {
      extraFields.iteration = currentIteration();
    }

    // For tasks, ensure definition_of_done exists
    if (options.type === 'task' && !extraFields.definition_of_done) {
      extraFields.definition_of_done = ['TODO: define definition of done'];
    }

    const result = scaffoldArtifact({
      repoRoot,
      type: options.type,
      title: options.title,
      extraFields,
      workspace: options.workspace,
    });

    // Output as JSON for easy agent parsing
    console.log(JSON.stringify({
      created: true,
      id: result.id,
      path: result.relativePath,
    }));
  });

const index = program.command('index').description('Derived index operations');

index
  .command('build')
  .description('Build index/* from content/*')
  .option('--qmd', 'Install (first run) and (re)build the optional local qmd semantic index under .hey/qmd/')
  .action(async (options) => {
    const built = buildIndexes(repoRoot);
    console.log(`Indexed ${built.manifest.length} artifact(s).`);
    // Keep the optional qmd index fresh. Explicit --qmd installs+builds. Otherwise
    // opportunistically refresh ONLY when qmd is already installed+built AND stale —
    // so every command that runs `index build` (morning/sync/standup/...) keeps qmd
    // current, with no install or surprise downloads on machines that don't use it.
    const { isQmdAvailable, isQmdIndexFresh, buildQmdIndex } = await import('./lib/qmd-backend.mjs');
    const opportunistic = !options.qmd && isQmdAvailable(repoRoot) && !isQmdIndexFresh(repoRoot);
    if (options.qmd || opportunistic) {
      try {
        const r = await buildQmdIndex(repoRoot);
        console.log(`qmd index: ${r.chunks_embedded} chunk(s) embedded over [${r.collections.join(', ')}] at ${r.index_path}`);
      } catch (error) {
        console.error(`qmd index ${options.qmd ? 'build' : 'refresh'} failed (lexical index is unaffected): ${error.message}`);
        if (options.qmd) process.exitCode = 1;
      }
    }
  });

index
  .command('watch')
  .description('Watch content/ and rebuild indexes on change')
  .action(() => {
    console.log('Watching content/ for changes...');

    let timer;
    const scheduleBuild = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          const built = buildIndexes(repoRoot);
          console.log(`[index] rebuilt ${built.manifest.length} artifact(s) at ${new Date().toISOString()}`);
        } catch (error) {
          console.error(`[index] rebuild failed: ${error.message}`);
        }
      }, 250);
    };

    scheduleBuild();
    const watcher = chokidar.watch([resolve(repoRoot, 'content'), resolve(repoRoot, 'workspace')], { ignoreInitial: true });
    watcher.on('all', scheduleBuild);
  });

const db = program.command('db').description('Local derived sqlite catalog');

db
  .command('build')
  .description('Build .hey/catalog.sqlite from index/manifest.jsonl')
  .action(async () => {
    const { buildCatalogDatabase } = await import('./lib/catalog-db.mjs');
    buildIndexes(repoRoot);
    const path = buildCatalogDatabase(repoRoot);
    console.log(`Catalog DB built: ${path}`);
  });

db
  .command('query')
  .description('Run SQL query against local catalog (auto-rebuilds index/catalog when stale)')
  .argument('<sql>', 'SQL statement')
  .option('--no-rebuild', 'Skip stale-detection auto-rebuild (CI / debugging escape hatch)')
  .action(async (sql, options) => {
    const { queryCatalog, ensureCatalogFresh } = await import('./lib/catalog-db.mjs');
    if (options.rebuild !== false) {
      const rebuilt = ensureCatalogFresh(repoRoot);
      if (rebuilt.manifest || rebuilt.db) {
        const parts = [];
        if (rebuilt.manifest) parts.push('index');
        if (rebuilt.db) parts.push('catalog');
        console.error(`[hey db query] auto-rebuilt: ${parts.join(' + ')}`);
      }
    }
    const rows = queryCatalog({ repoRoot, sql });
    console.log(JSON.stringify(rows, null, 2));
  });

db
  .command('shell')
  .description('Interactive SQL shell against local catalog (auto-rebuilds index/catalog when stale)')
  .option('--no-rebuild', 'Skip stale-detection auto-rebuild (CI / debugging escape hatch)')
  .action(async (options) => {
    const { queryCatalog, ensureCatalogFresh } = await import('./lib/catalog-db.mjs');
    if (options.rebuild !== false) {
      const rebuilt = ensureCatalogFresh(repoRoot);
      if (rebuilt.manifest || rebuilt.db) {
        const parts = [];
        if (rebuilt.manifest) parts.push('index');
        if (rebuilt.db) parts.push('catalog');
        console.error(`[hey db shell] auto-rebuilt: ${parts.join(' + ')}`);
      }
    }
    const rl = readline.createInterface({ input, output });
    console.log("hey db shell. Enter SQL or '.exit'.");

    while (true) {
      const line = (await rl.question('sql> ')).trim();
      if (!line) continue;
      if (line === '.exit' || line === '.quit') break;

      try {
        const rows = queryCatalog({ repoRoot, sql: line });
        console.log(JSON.stringify(rows, null, 2));
      } catch (error) {
        console.error(error.message);
      }
    }

    rl.close();
  });

program
  .command('search')
  .description('Search indexed artifacts with optional filters')
  .argument('<query>', 'Search query')
  .option('--type <type>')
  .option('--area <area>')
  .option('--status <status>')
  .option('--owner <owner>')
  .option('--author <author>')
  .option('--entity <entity>')
  .option('--limit <limit>', 'Result limit', '20')
  .option('--mode <mode>', 'explore|decide', 'explore')
  .option('--backend <backend>', 'auto|lexical|qmd (auto uses the local qmd index when present)', 'auto')
  .option('--include-knowledge', 'Include external knowledge (Slack, Confluence, Drive, GitHub context)')
  .option('--knowledge-owner <owner>', 'Filter knowledge by workspace owner ("*" for all)')
  .action(async (query, options) => {
    if (options.includeKnowledge) {
      const results = await searchUnified(
        query,
        {
          type: options.type,
          area: options.area,
          status: options.status,
          owner: options.knowledgeOwner ?? '*',
          author: options.author,
          entity: options.entity,
        },
        {
          repoRoot,
          limit: Number(options.limit),
          mode: options.mode,
          backend: options.backend,
        }
      );
      console.log(JSON.stringify(results, null, 2));
    } else {
      const results = await searchRepositoryAdaptive(
        query,
        {
          type: options.type,
          area: options.area,
          status: options.status,
          owner: options.owner,
          author: options.author,
          entity: options.entity
        },
        {
          repoRoot,
          limit: Number(options.limit),
          mode: options.mode,
          backend: options.backend,
        }
      );
      console.log(JSON.stringify(results, null, 2));
    }
    // Recommend qmd to members who run real queries without it installed.
    if (query && String(query).trim()) {
      try {
        const { recommendQmdInstall } = await import('./lib/qmd-backend.mjs');
        recommendQmdInstall(repoRoot);
      } catch { /* never let a hint break search */ }
    }
  });

const deps = program.command('deps').description('Dependency knowledge-base retrieval');

deps
  .command('check')
  .description('Surface dependency obligations for an intended change')
  .argument('<intent>', 'Free-text change intent')
  .option('--repos <repos>', 'Comma-separated repo hints')
  .option('--paths <paths>', 'Comma-separated path hints')
  .option('--area <area>', 'Area hint')
  .option('--entities <entities>', 'Comma-separated entity hints')
  .option('--limit <limit>', 'Result limit', '10')
  .option('--json', 'Output raw JSON')
  .action(async (intent, options) => {
    buildIndexes(repoRoot);
    // qmd semantic recall is the PRIMARY recall channel for the deps gate
    // (decision_adr-kb-wide-change-contracts): it surfaces contracts whose
    // trigger terms don't lexically overlap the intent. Still per-machine
    // optional — absent/failed degrades to structured + lexical, but loudly.
    let semanticById;
    try {
      const { ensureFreshIndex, searchQmdHybrid } = await import('./lib/qmd-backend.mjs');
      if (await ensureFreshIndex(repoRoot)) {
        const hits = await searchQmdHybrid(repoRoot, intent, { limit: 50 });
        semanticById = new Map(hits.map((h) => [h.id, h.score]));
      }
    } catch { /* qmd failed — fall back to structured + lexical */ }
    if (!semanticById) {
      console.error('deps check: semantic recall unavailable (qmd not installed or failed) — structured + lexical only; recall is degraded.');
      console.error('  Enable: ./hey index build --qmd   (decision_adr-kb-wide-change-contracts)');
    }
    const { checkDependencies } = await import('./lib/deps.mjs');
    const result = checkDependencies({
      repoRoot,
      intent,
      repos: options.repos ?? '',
      paths: options.paths ?? '',
      area: options.area ?? null,
      entities: options.entities ?? '',
      limit: Number(options.limit),
      semanticById
    });

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    if (result.matches.length === 0) {
      console.log(`No dependency matches found for: ${intent}`);
      return;
    }

    console.log(`Dependency matches for: ${intent}\n`);
    for (const [index, match] of result.matches.entries()) {
      console.log(`${index + 1}. ${match.id} — ${match.title} [score ${match.score.toFixed(2)}]`);
      if (match.reasons.length > 0) {
        console.log(`   Why: ${match.reasons.join('; ')}`);
      }
      for (const obligation of match.obligations) {
        console.log(`   [${obligation.severity}] ${obligation.title}`);
        for (const action of obligation.actions) {
          console.log(`   - ${action}`);
        }
      }
      if (match.verification.length > 0) {
        console.log(`   Verification: ${match.verification.join('; ')}`);
      }
      if (match.related_artifacts.length > 0) {
        console.log(`   Related context: ${match.related_artifacts.map((item) => item.id).join(', ')}`);
      }
      console.log('');
    }
  });

deps
  .command('list')
  .description('List authoritative dependency notes')
  .option('--repo <repo>', 'Filter by repo')
  .option('--area <area>', 'Filter by area')
  .option('--entity <entity>', 'Filter by entity')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    buildIndexes(repoRoot);
    const { listDependencies } = await import('./lib/deps.mjs');
    const results = listDependencies({
      repoRoot,
      repo: options.repo ?? null,
      area: options.area ?? null,
      entity: options.entity ?? null,
    });

    if (options.json) {
      console.log(JSON.stringify(results, null, 2));
      return;
    }

    if (results.length === 0) {
      console.log('No dependency notes found.');
      return;
    }

    console.log(`\n  ${'ID'.padEnd(38)} ${'Area'.padEnd(18)} ${'Owner'.padEnd(12)} Title`);
    console.log(`  ${'─'.repeat(38)} ${'─'.repeat(18)} ${'─'.repeat(12)} ${'─'.repeat(32)}`);
    for (const result of results) {
      console.log(`  ${result.id.padEnd(38)} ${(result.area ?? '-').padEnd(18)} ${(result.owner ?? '-').padEnd(12)} ${result.title}`);
    }
    console.log(`\n  ${results.length} dependency note(s)\n`);
  });

deps
  .command('show')
  .description('Show one dependency note with related context')
  .argument('<id>', 'Dependency note id')
  .option('--json', 'Output raw JSON')
  .action(async (id, options) => {
    buildIndexes(repoRoot);
    const { showDependency } = await import('./lib/deps.mjs');
    const result = showDependency({ repoRoot, id });

    if (!result) {
      console.error(`Dependency note not found: ${id}`);
      process.exitCode = 1;
      return;
    }

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.log(`${result.id} — ${result.title}\n`);
    console.log(`Path: ${result.path}`);
    if (result.area) console.log(`Area: ${result.area}`);
    if (result.owner) console.log(`Owner: ${result.owner}`);
    console.log('\nTriggers:');
    console.log(JSON.stringify(result.contract.triggers, null, 2));
    console.log('\nObligations:');
    console.log(JSON.stringify(result.contract.obligations, null, 2));
    if (result.contract.verification.length > 0) {
      console.log('\nVerification:');
      console.log(JSON.stringify(result.contract.verification, null, 2));
    }
    if (result.related_artifacts.length > 0) {
      console.log('\nRelated context:');
      for (const item of result.related_artifacts) {
        console.log(`- ${item.id} (${item.type})`);
      }
    }
  });

const reposCmd = program.command('repos').description('Repository registry and situational cross-repo routing');

reposCmd
  .command('list')
  .description('List organizations and repositories in content/vocab/repos.yml')
  .option('--org <org>', 'Filter by organization id')
  .option('--status <status>', 'Filter by repo status (active|dormant|archive|reference|retired)')
  .option('--role <role>', 'Filter by repo role')
  .option('--cloned', 'Only show repos cloned locally')
  .option('--member <member>', 'Member name for local path overrides', process.env.MEMBER)
  .option('--json', 'Output JSON')
  .action((options) => {
    const vocab = loadReposVocab(repoRoot);
    const enriched = enrichReposVocab(vocab, { repoRoot, member: options.member });
    const filteredRepos = enriched.repos.filter((r) => {
      if (options.org && r.org !== options.org) return false;
      if (options.status && r.status !== options.status) return false;
      if (options.role && r.role !== options.role) return false;
      if (options.cloned && !r.cloned) return false;
      return true;
    });

    if (options.json) {
      console.log(JSON.stringify({ orgs: enriched.orgs, repos: filteredRepos }, null, 2));
      return;
    }

    console.log(formatReposList(enriched, options));
  });

reposCmd
  .command('situations')
  .description('List situational repo mappings configured in content/vocab/repos.yml')
  .option('--member <member>', 'Member name for local path overrides', process.env.MEMBER)
  .option('--json', 'Output JSON')
  .action((options) => {
    const vocab = loadReposVocab(repoRoot);
    const enriched = enrichReposVocab(vocab, { repoRoot, member: options.member });
    if (options.json) {
      console.log(JSON.stringify({ situations: enriched.situations }, null, 2));
      return;
    }
    console.log(formatSituationsList(enriched.situations));
  });

reposCmd
  .command('resolve <query...>')
  .description('Resolve which repositories, entrypoints, and playbooks to consult for a situation or topic')
  .option('--limit <limit>', 'Maximum situations to return', '5')
  .option('--member <member>', 'Member name for local path overrides', process.env.MEMBER)
  .option('--json', 'Output JSON')
  .action((queryParts, options) => {
    const query = queryParts.join(' ');
    const vocab = loadReposVocab(repoRoot);
    const matches = resolveSituations(vocab, query, {
      repoRoot,
      member: options.member,
      limit: Number(options.limit) || 5,
    });
    if (options.json) {
      console.log(JSON.stringify({ query, matches }, null, 2));
      return;
    }
    console.log(formatSituationResolution(matches, query));
  });

const context = program.command('context').description('Context-pack compilation');

context
  .command('compile')
  .description('Compile a context pack')
  .requiredOption('--mode <mode>', 'explore|decide')
  .requiredOption('--intent <intent>', 'Objective intent')
  .option('--area <area>')
  .option('--days <days>', 'Lookback days', '90')
  .option('--types <types>', 'Comma-separated allowed types')
  .option('--entities <entities>', 'Comma-separated entities')
  .option('--query <query>')
  .option('--limit <limit>', 'Candidate limit', '12')
  .option('--out <path>', 'Output file path')
  .action((options) => {
    const pack = compileContextPack({
      repoRoot,
      mode: options.mode,
      intent: options.intent,
      area: options.area,
      time_window_days: Number(options.days),
      types_allowed: options.types
        ? options.types.split(',').map((item) => item.trim()).filter(Boolean)
        : undefined,
      entities: options.entities
        ? options.entities.split(',').map((item) => item.trim()).filter(Boolean)
        : undefined,
      query: options.query,
      limit: Number(options.limit)
    });

    const payload = `${JSON.stringify(pack, null, 2)}\n`;
    if (options.out) {
      const outPath = resolve(repoRoot, options.out);
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, payload, 'utf8');
      console.log(`Context pack written to ${outPath}`);
    } else {
      console.log(payload);
    }
  });

const agent = program.command('agent').description('Agent run contract utilities');

agent
  .command('run')
  .description('Record an agent run envelope in .hey/runs')
  .requiredOption('--role <role>', 'Agent role')
  .requiredOption('--objective <objective>', 'Run objective')
  .requiredOption('--mode <mode>', 'explore|decide')
  .option('--context <path>', 'Path to context pack JSON')
  .action((options) => {
    const id = runId();
    const runDir = resolve(repoRoot, '.hey', 'runs', id);
    mkdirSync(runDir, { recursive: true });

    const contextPack = options.context
      ? JSON.parse(readFileSync(resolve(repoRoot, options.context), 'utf8'))
      : compileContextPack({
          repoRoot,
          mode: options.mode,
          intent: options.objective,
          time_window_days: 30,
        });

    writeFileSync(resolve(runDir, 'context_pack.json'), `${JSON.stringify(contextPack, null, 2)}\n`, 'utf8');
    writeFileSync(
      resolve(runDir, 'agent_io.json'),
      `${JSON.stringify(
        {
          objective: options.objective,
          mode: options.mode,
          role: options.role,
          started_at: new Date().toISOString(),
          artifacts: [],
          sources_records: [],
          confidence: 0.5,
          open_questions: [],
          approval_requests: []
        },
        null,
        2
      )}\n`,
      'utf8'
    );
    writeFileSync(resolve(runDir, 'patch.diff'), '', 'utf8');

    console.log(`Run scaffolded at ${runDir}`);
  });

const graph = program
  .command('graph')
  .alias('kg')
  .description('Self-contained Knowledge Graph operations (projection, search, traversal, export)');

graph
  .command('build')
  .description('Rebuild .kg/graph.sqlite and .kg/graph.jsonl from source artifacts')
  .action(async () => {
    const { runKg } = await import('./kg.mjs');
    await runKg(['build']);
  });

graph
  .command('stats')
  .description('Display knowledge graph statistics and memory breakdown')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['stats'];
    if (options.rebuild === false) args.push('--no-rebuild');
    await runKg(args);
  });

graph
  .command('search')
  .description('Search nodes in the knowledge graph')
  .argument('<term>', 'Search query')
  .option('--ns <namespace>', 'Filter by namespace (mgmt, skill, vocab, question, tacit, mem, ext, src)')
  .option('--kind <kind>', 'Filter by node kind')
  .option('--limit <n>', 'Maximum results', '20')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .action(async (term, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['search', term, `--limit=${options.limit}`];
    if (options.ns) args.push(`--ns=${options.ns}`);
    if (options.kind) args.push(`--kind=${options.kind}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    await runKg(args);
  });

graph
  .command('node')
  .description('Inspect a single node by ID (accepts bare IDs like task_x)')
  .argument('<id>', 'Node ID (e.g. mgmt:task_..., skill:..., vocab:entity:...)')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['node', id];
    if (options.rebuild === false) args.push('--no-rebuild');
    await runKg(args);
  });

graph
  .command('neighborhood')
  .description('Explore adjacent nodes in the graph (bounded typed walk)')
  .argument('<id>', 'Node ID')
  .option('--hops <n>', 'Hop distance', '2')
  .option('--rel <types>', 'Comma-separated relation filter')
  .option('--ns <namespaces>', 'Comma-separated namespace filter')
  .option('--dir <direction>', 'out | in | both', 'out')
  .option('--derived', 'Include derived reciprocal edges')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output raw JSON')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['neighborhood', id, `--hops=${options.hops}`, `--dir=${options.dir}`];
    if (options.rel) args.push(`--rel=${options.rel}`);
    if (options.ns) args.push(`--ns=${options.ns}`);
    if (options.derived) args.push('--derived');
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('backlinks')
  .description('List incoming edges grouped by relation')
  .argument('<id>', 'Node ID')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output raw JSON')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['backlinks', id];
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('children')
  .description('List child nodes connected via parent_of or advanced_by')
  .argument('<id>', 'Node ID')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output raw JSON')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['children', id];
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('path')
  .description('Find shortest path between two nodes')
  .argument('<from>', 'Start node ID')
  .argument('<to>', 'Target node ID')
  .option('--via-vocab', 'Allow traversing through intermediate vocab hubs')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output raw JSON')
  .action(async (from, to, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['path', from, to];
    if (options.viaVocab) args.push('--via-vocab');
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('isolated')
  .description('List nodes with zero authored edges')
  .option('--ns <namespace>', 'Filter by namespace')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['isolated'];
    if (options.ns) args.push(`--ns=${options.ns}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('export')
  .description('Export sanitized or full knowledge graph for external consumers')
  .option('--scope <scope>', 'public (sanitized) | all (full)', 'public')
  .option('--format <format>', 'jsonl | json | sqlite', 'jsonl')
  .option('--ns <namespaces>', 'Comma-separated namespace filter')
  .option('--out <path>', 'Output destination path')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['export', `--scope=${options.scope}`, `--format=${options.format}`];
    if (options.ns) args.push(`--ns=${options.ns}`);
    if (options.out) args.push(`--out=${options.out}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    await runKg(args);
  });

graph
  .command('validate')
  .description('Validate knowledge graph source adapters and edge consistency')
  .option('--strict', 'Treat missing, stale, or orphan kg-encoded YAML targets as hard errors')
  .option('--json', 'Output report as JSON')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['validate'];
    if (options.strict) args.push('--strict');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('pending')
  .description('List missing, stale, invalid, or orphan index/kg-encoded/*.yml targets')
  .option('--json', 'Output as JSON')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['pending'];
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('stamp')
  .description('Stamp source_sha256 and validate kg-encoded/v1 YAML file(s)')
  .argument('<paths...>', 'Encoded YAML file path(s)')
  .action(async (paths) => {
    const { runKg } = await import('./kg.mjs');
    await runKg(['stamp', ...paths]);
  });

graph
  .command('scaffold')
  .description('Create a skeleton kg-encoded/v1 YAML file for AI agent completion')
  .argument('<target>', 'Source ID (e.g. playbook_x, skill:x), source path, or encoded path')
  .option('--force', 'Overwrite existing file')
  .action(async (target, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['scaffold', target];
    if (options.force) args.push('--force');
    await runKg(args);
  });

graph
  .command('prune-orphans')
  .description('Remove orphan index/kg-encoded/*.yml files whose source was archived or removed')
  .option('--dry-run', 'Preview orphans without deleting')
  .option('--json', 'Output as JSON')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['prune-orphans'];
    if (options.dryRun) args.push('--dry-run');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('guidance')
  .description('Show procedural DAG guidance and governing rules for a playbook, skill, or step')
  .argument('<id>', 'Playbook, skill, or proc step ID')
  .option('--at <step>', 'Active step ID or tool name')
  .option('--hops <n>', 'Hop horizon', '2')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output as JSON')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['guidance', id, `--hops=${options.hops}`];
    if (options.at) args.push(`--at=${options.at}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('rules')
  .description('List active rule:* propositions governing or encoded by target')
  .argument('[target]', 'Optional repo, entity, skill, or artifact ID')
  .option('--kind <kind>', 'Filter by invariant | rule | claim')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output as JSON')
  .action(async (target, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['rules'];
    if (target) args.push(target);
    if (options.kind) args.push(`--kind=${options.kind}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('frames')
  .description('Query N-ary grammatical frames and run slot commutation (--vary)')
  .option('--pred <verb>', 'Filter by atomic predicate verb')
  .option('--stance <stances>', 'Comma-separated stances (active,pilot,candidate,superseded,rejected,observed)')
  .option('--where <cond>', 'Slot filter theta[:subrole]=val (repeatable)', (val, prev) => [...prev, val], [])
  .option('--vary <slot>', 'Run paradigmatic commutation across target slot (theta or theta:subrole)')
  .option('--source <id>', 'Filter by source artifact/skill ID')
  .option('--limit <n>', 'Maximum frames', '50')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output as JSON')
  .action(async (options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['frames', `--limit=${options.limit}`];
    if (options.pred) args.push(`--pred=${options.pred}`);
    if (options.stance) args.push(`--stance=${options.stance}`);
    for (const w of options.where ?? []) args.push(`--where=${w}`);
    if (options.vary) args.push(`--vary=${options.vary}`);
    if (options.source) args.push(`--source=${options.source}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('analogues')
  .description('Find paradigmatic analogues with FCA facet contrast and slot parity')
  .argument('<id>', 'Seed node ID or alias (e.g. core-service, hey-mgmt)')
  .option('--facet <facet>', 'Filter candidates by facet')
  .option('--slot <slot>', 'Filter candidates filling grammatical slot')
  .option('--kind <kind>', 'Filter candidates by node kind')
  .option('--limit <n>', 'Maximum analogues', '10')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output as JSON')
  .action(async (id, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['analogues', id, `--limit=${options.limit}`];
    if (options.facet) args.push(`--facet=${options.facet}`);
    if (options.slot) args.push(`--slot=${options.slot}`);
    if (options.kind) args.push(`--kind=${options.kind}`);
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

graph
  .command('analogy')
  .description('Solve proportional structural analogy A : B :: C : ? over N-ary frames')
  .argument('<a>', 'Source A')
  .argument('<b>', 'Target B')
  .argument('<c>', 'Analogue base C')
  .option('--limit <n>', 'Maximum answers', '5')
  .option('--no-rebuild', 'Skip staleness auto-rebuild')
  .option('--json', 'Output as JSON')
  .action(async (a, b, c, options) => {
    const { runKg } = await import('./kg.mjs');
    const args = ['analogy', a, b, c, `--limit=${options.limit}`];
    if (options.rebuild === false) args.push('--no-rebuild');
    if (options.json) args.push('--json');
    await runKg(args);
  });

const mission = program.command('mission').description('Mission brief utilities');

function runMissionCompileCommand(options) {
  try {
    buildIndexes(repoRoot);
    const missionBrief = compileMissionBrief(repoRoot, {
      taskId: options.task,
      dependencyLimit: Number(options.dependencyLimit ?? 5),
    });
    const written = options.write === false
      ? null
      : writeMissionPack(repoRoot, missionBrief, { outDir: options.out ?? undefined });

    if (options.json) {
      console.log(JSON.stringify({ mission: missionBrief, written }, null, 2));
      return;
    }

    if (written) {
      console.log(`Mission pack written: ${written.out_dir}\n`);
    }
    console.log(renderMissionMarkdown(missionBrief));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

for (const commandName of ['compile', 'draft']) {
  mission
    .command(commandName)
    .description(commandName === 'compile' ? 'Compile a mission brief from a task id' : 'Draft a mission brief from a task id')
    .requiredOption('--task <taskId>', 'Task ID')
    .option('--dependency-limit <n>', 'Dependency match limit', '5')
    .option('--out <path>', 'Output directory (default: .hey/missions/<task_id>)')
    .option('--no-write', 'Do not write mission.json/mission.md')
    .option('--json', 'Output JSON')
    .action(runMissionCompileCommand);
}

const loop = program.command('loop').description('Loop control projections');

loop
  .command('board')
  .description('Show tasks grouped by driver attention lane')
  .option('--member <member>', 'Filter by owner/member')
  .option('--iteration <iteration>', 'Filter by iteration')
  .option('--done-since-days <days>', 'Days of done tasks to include', '7')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    buildIndexes(repoRoot);
    const board = buildLoopBoard(repoRoot, {
      member: options.member ?? null,
      iteration: options.iteration ?? null,
      doneSinceDays: Number(options.doneSinceDays),
      today: options.today ?? null,
    });

    if (options.json) {
      console.log(JSON.stringify(board, null, 2));
      return;
    }

    console.log(formatLoopBoard(board));
  });

loop
  .command('brief')
  .description('Show a compact human-driver brief')
  .option('--member <member>', 'Filter by owner/member')
  .option('--iteration <iteration>', 'Filter by iteration')
  .option('--done-since-days <days>', 'Days of done tasks to include', '7')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    buildIndexes(repoRoot);
    const brief = buildLoopBrief(repoRoot, {
      member: options.member ?? null,
      iteration: options.iteration ?? null,
      doneSinceDays: Number(options.doneSinceDays),
      today: options.today ?? null,
    });

    if (options.json) {
      console.log(JSON.stringify(brief, null, 2));
      return;
    }

    console.log(formatLoopBrief(brief));
  });

loop
  .command('horizon')
  .description('Show upcoming tasks and packets bucketed by due-date window')
  .option('--member <member>', 'Filter by owner/member')
  .option('--iteration <iteration>', 'Filter by iteration')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--no-undated', 'Hide the "No due date" bucket')
  .option('--no-beyond', 'Hide the "Beyond 30d" bucket')
  .option('--json', 'Output JSON')
  .action((options) => {
    buildIndexes(repoRoot);
    const horizon = buildLoopHorizon(repoRoot, {
      member: options.member ?? null,
      iteration: options.iteration ?? null,
      today: options.today ?? null,
      includeUndated: options.undated !== false,
      includeBeyond: options.beyond !== false,
    });

    if (options.json) {
      console.log(JSON.stringify(horizon, null, 2));
      return;
    }

    console.log(formatLoopHorizon(horizon));
  });

loop
  .command('digest')
  .description('Compose the ephemeral morning digest for a member (D2 pilot); --record updates inbox state and marks due packets surfaced')
  .requiredOption('--member <member>', 'Member the digest is for')
  .option('--date <date>', 'Override today (YYYY-MM-DD)')
  .option('--record', 'Record inbox-delta state and due-packet surfaced markers; digest itself remains output-only')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const digest = buildLoopDigest(repoRoot, {
        member: options.member,
        today: options.date ?? null,
      });
      const markdown = formatLoopDigest(digest);
      let written = null;
      if (options.record) {
        written = recordLoopDigest(repoRoot, digest);
      }

      if (options.json) {
        console.log(JSON.stringify({ ...digest, written }, null, 2));
        return;
      }
      console.log(markdown);
      if (written) {
        console.log(`Recorded state: ${written.state_path}`);
        if (written.packets_marked.length > 0) {
          console.log(`Packets marked surfaced: ${written.packets_marked.join(', ')}`);
        }
      }
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

loop
  .command('pr-check')
  .description('Flag open tasks whose referenced pull requests have all merged')
  .option('--member <member>', 'Filter by owner')
  .option('--concurrency <n>', 'Parallel GitHub reads', '8')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    buildIndexes(repoRoot);
    const report = await buildPrCheck(repoRoot, {
      member: options.member ?? null,
      concurrency: Number(options.concurrency),
    });

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(formatPrCheck(report));
  });

const iteration = program.command('iteration').description('Iteration boundary mechanics');

iteration
  .command('carry')
  .description('Carry open committed tasks into the next iteration, incrementing slip counts (automatic per D3)')
  .requiredOption('--to <iteration>', 'Target iteration (YYYY-WNN)')
  .option('--from <iteration>', 'Source iteration (default: most recent past iteration on open tasks)')
  .option('--member <member>', 'Restrict to one owner')
  .option('--dry-run', 'Print the plan without writing')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const plan = buildCarryPlan(repoRoot, {
        to: options.to,
        from: options.from ?? null,
        member: options.member ?? null,
        today: options.today ?? null,
      });
      let applied = null;
      if (!options.dryRun) {
        applied = applyCarryPlan(repoRoot, plan);
        buildIndexes(repoRoot);
      }

      if (options.json) {
        console.log(JSON.stringify({ ...plan, dry_run: Boolean(options.dryRun), applied }, null, 2));
        return;
      }
      console.log(formatCarryPlan(plan, { dryRun: Boolean(options.dryRun) }));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

iteration
  .command('prepackage')
  .description('Precompute the iteration-turn ceremony inputs: carry candidates, hygiene batch, closed list, capacity vs cap')
  .option('--closing <iteration>', 'Iteration being closed (default: current YYYY-WNN)')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--no-pr', 'Skip the merged-PR check (offline runs)')
  .option('--concurrency <n>', 'Parallel GitHub reads for the PR check', '8')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      buildIndexes(repoRoot);
      const pkg = await buildIterationPrepackage(repoRoot, {
        closing: options.closing ?? null,
        today: options.today ?? null,
        pr: options.pr !== false,
        concurrency: Number(options.concurrency),
      });

      if (options.json) {
        console.log(JSON.stringify(pkg, null, 2));
        return;
      }
      console.log(formatIterationPrepackage(pkg));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

const hygiene = program.command('hygiene').description('Read-only task hygiene detection');

hygiene
  .command('check')
  .description('Emit one batch of hygiene proposals (never mutates)')
  .option('--member <member>', 'Filter by owner')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--no-pr', 'Skip the merged-PR check (offline runs)')
  .option('--concurrency <n>', 'Parallel GitHub reads for the PR check', '8')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    buildIndexes(repoRoot);
    const report = await buildHygieneReport(repoRoot, {
      member: options.member ?? null,
      today: options.today ?? null,
      pr: options.pr !== false,
      concurrency: Number(options.concurrency),
    });

    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(formatHygieneReport(report));
  });

const initiativeCmd = program.command('initiative').description('Product initiative kickoff contract (decision_adr-product-initiative-kickoff)');

initiativeCmd
  .command('check')
  .description('Report kickoff gaps, task gaps, slips, scope changes and component rollup for active product initiatives (read-only)')
  .option('--member <member>', 'Filter by initiative owner')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    buildIndexes(repoRoot);
    const report = buildProductInitiativeReport(repoRoot, {
      member: options.member ?? null,
      today: options.today ?? null,
    });
    if (options.json) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }
    console.log(formatProductInitiativeReport(report));
  });

initiativeCmd
  .command('kickoff <id>')
  .description('Freeze a product initiative plan: record x_kickoff_date and x_baseline_tasks, plan → active')
  .option('--date <date>', 'Kickoff date (default: today, YYYY-MM-DD)')
  .option('--dry-run', 'Print the baseline without writing')
  .option('--json', 'Output JSON')
  .action((id, options) => {
    try {
      buildIndexes(repoRoot);
      const result = kickoffInitiative(repoRoot, id, { date: options.date ?? null, dryRun: Boolean(options.dryRun) });
      if (!options.dryRun) buildIndexes(repoRoot);
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`${result.dry_run ? '[dry-run] ' : ''}Kicked off ${result.id} on ${result.kickoff_date} (status: ${result.status})`);
      console.log(`Baseline (${result.baseline_tasks.length}): ${result.baseline_tasks.join(', ')}`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

initiativeCmd
  .command('alert')
  .description('Send one inbox item per product initiative with gaps to its owner; lists only gaps not reminded to that owner within 7 days')
  .option('--member <member>', 'Restrict to one initiative owner')
  .option('--from <member>', 'Sender recorded on the inbox item', 'system')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--dry-run', 'List what would be sent without writing')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const result = sendProductGapAlerts(repoRoot, {
        member: options.member ?? null,
        from: options.from,
        today: options.today ?? null,
        dryRun: Boolean(options.dryRun),
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      if (result.results.length === 0) {
        console.log('No product initiative gaps to alert.');
        return;
      }
      for (const entry of result.results) {
        console.log(`${entry.action}\t${entry.id}\t${entry.owner ?? '-'}\t${entry.reason ?? `${entry.gaps} gap(s)`}`);
      }
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

const packet = program.command('packet').description('Scheduled action packet utilities');

packet
  .command('list')
  .description('List scheduled action packets')
  .option('--member <member>', 'Filter by owner/audience/member')
  .option('--due-before <date>', 'Include packets due on or before date (YYYY-MM-DD)')
  .option('--include-future', 'Include future packets')
  .option('--status <status>', 'Packet status', 'active')
  .option('--json', 'Output JSON')
  .action((options) => {
    const packets = listScheduledActionPackets(repoRoot, {
      member: options.member ?? null,
      dueBefore: options.dueBefore ?? null,
      includeFuture: Boolean(options.includeFuture),
      status: options.status ?? 'active',
    });

    if (options.json) {
      console.log(JSON.stringify(packets, null, 2));
      return;
    }

    console.log(formatScheduledActionPackets(packets));
  });

packet
  .command('new')
  .description('Create a workspace scheduled action packet')
  .requiredOption('--workspace <member>', 'Workspace member')
  .requiredOption('--title <title>', 'Packet title')
  .requiredOption('--trigger-at <date>', 'Trigger date/time')
  .requiredOption('--action <text>', 'Prescribed action')
  .option('--audience <audience>', 'Comma-separated audience')
  .option('--allowed-actions <actions>', 'Comma-separated allowed actions')
  .option('--expected-output <text>', 'Expected output')
  .option('--write-back <location>', 'Write-back location')
  .option('--escalation <rule>', 'Escalation rule')
  .option('--expiry <date>', 'Expiry date/time')
  .option('--recurrence <rule>', 'Recurrence rule')
  .action((options) => {
    const splitList = (value) => String(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
    const audience = splitList(options.audience);
    const allowedActions = splitList(options.allowedActions);
    const extraFields = {
      owner: options.workspace,
      status: 'active',
      x_kind: 'scheduled_action',
      x_trigger_at: options.triggerAt,
      x_prescribed_action: options.action,
      ...(audience.length > 0 ? { x_audience: audience } : {}),
      ...(allowedActions.length > 0 ? { x_allowed_actions: allowedActions } : {}),
      ...(options.expectedOutput ? { x_expected_output: options.expectedOutput } : {}),
      ...(options.writeBack ? { x_write_back_location: options.writeBack } : {}),
      ...(options.escalation ? { x_escalation_rule: options.escalation } : {}),
      ...(options.expiry ? { x_expiry: options.expiry } : {}),
      ...(options.recurrence ? { x_recurrence: options.recurrence } : {}),
    };
    const result = scaffoldArtifact({
      repoRoot,
      type: 'note',
      title: options.title,
      extraFields,
      workspace: options.workspace,
    });
    const artifact = parseArtifact(result.path, repoRoot);
    const body = [
      `# ${options.title}`,
      '',
      '## Action',
      '',
      options.action,
      '',
      '## Expected Output',
      '',
      options.expectedOutput ?? 'Record the result in the configured write-back location.',
      '',
    ].join('\n');
    writeArtifact(result.path, artifact.frontmatter, body);

    console.log(JSON.stringify({
      created: true,
      id: result.id,
      path: result.relativePath,
    }, null, 2));
  });

const meeting = program.command('meeting').description('Meeting import and sync utilities');

meeting
  .command('import-gmail')
  .description('Import meeting notes discovered from Gemini Gmail notifications')
  .option('--since <iso>', 'Only import Gmail notifications updated on/after this ISO timestamp')
  .option('--limit <n>', 'Maximum Gmail notifications to process', '20')
  .option('--dry-run', 'Preview actions without writing files')
  .option('--git-sync', 'Pull, validate, and push tracked meeting changes after import')
  .action(async (options) => {
    try {
      const { importGmailMeetings } = await import('./lib/meeting-sync/importer.mjs');
      const result = await importGmailMeetings({
        repoRoot,
        since: options.since ?? null,
        limit: Number(options.limit),
        dryRun: Boolean(options.dryRun),
        gitSync: Boolean(options.gitSync),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.log(JSON.stringify({ error: error.message }, null, 2));
      process.exitCode = 1;
    }
  });

meeting
  .command('import-notion')
  .description('Import meeting notes from the configured Notion meeting database')
  .option('--since <iso>', 'Only import Notion pages updated on/after this ISO timestamp')
  .option('--limit <n>', 'Maximum Notion pages to process', '20')
  .option('--dry-run', 'Preview actions without writing files')
  .option('--git-sync', 'Pull, validate, and push tracked meeting changes after import')
  .action(async (options) => {
    try {
      const { importNotionMeetings } = await import('./lib/meeting-sync/importer.mjs');
      const result = await importNotionMeetings({
        repoRoot,
        since: options.since ?? null,
        limit: Number(options.limit),
        dryRun: Boolean(options.dryRun),
        gitSync: Boolean(options.gitSync),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.log(JSON.stringify({ error: error.message }, null, 2));
      process.exitCode = 1;
    }
  });

meeting
  .command('import-all')
  .description('Import Gmail-discovered Google meeting notes and Notion meeting pages in one run')
  .option('--since <iso>', 'Only import sources updated on/after this ISO timestamp')
  .option('--limit <n>', 'Maximum items to process per source', '20')
  .option('--dry-run', 'Preview actions without writing files')
  .option('--git-sync', 'Pull, validate, and push tracked meeting changes after import')
  .action(async (options) => {
    try {
      const { importAllMeetings } = await import('./lib/meeting-sync/importer.mjs');
      const result = await importAllMeetings({
        repoRoot,
        since: options.since ?? null,
        limit: Number(options.limit),
        dryRun: Boolean(options.dryRun),
        gitSync: Boolean(options.gitSync),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.log(JSON.stringify({ error: error.message }, null, 2));
      process.exitCode = 1;
    }
  });

meeting
  .command('notify')
  .description('Ask all internal team members to read a meeting note via inbox')
  .argument('<meeting>', 'Meeting id or path to meeting markdown file')
  .option('--dry-run', 'Preview recipients without sending', false)
  .action(async (meetingArg, opts) => {
    try {
      const { notifyMeeting } = await import('./lib/meeting-notify.mjs');
      let meetingPath;
      if (meetingArg.endsWith('.md') && existsSync(resolve(repoRoot, meetingArg))) {
        meetingPath = resolve(repoRoot, meetingArg);
      } else if (existsSync(meetingArg)) {
        meetingPath = resolve(meetingArg);
      } else {
        const { loadManifest } = await import('./lib/indexer.mjs');
        const manifest = loadManifest(repoRoot);
        const entry = manifest.find((e) => e.id === meetingArg);
        if (!entry) {
          console.error(`Cannot resolve meeting: ${meetingArg}`);
          process.exitCode = 1;
          return;
        }
        meetingPath = resolve(repoRoot, entry.path);
      }
      const result = await notifyMeeting({ repoRoot, meetingPath, dryRun: Boolean(opts.dryRun) });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

const task = program.command('task').description('Task lifecycle commands');

task
  .command('new')
  .description('Create a new task artifact interactively')
  .option('--title <title>', 'Task title')
  .option('--area <area>', 'Area name')
  .option('--owner <owner>', 'Task owner')
  .option('--priority <priority>', 'Priority (do, plan, routine, drop)', 'plan')
  .option('--due <date>', 'Due date (YYYY-MM-DD)')
  .option('--iteration <iteration>', 'Iteration (e.g. 2026-W10)')
  .option('--no-interactive', 'Skip interactive prompts, use defaults')
  .action(async (options) => {
    const rl = readline.createInterface({ input, output });

    async function ask(question, defaultValue) {
      if (defaultValue) question += ` [${defaultValue}]`;
      const answer = (await rl.question(`${question}: `)).trim();
      return answer || defaultValue || '';
    }

    async function askList(question) {
      console.log(`${question} (enter each item, empty line to finish):`);
      const items = [];
      while (true) {
        const item = (await rl.question('  - ')).trim();
        if (!item) break;
        items.push(item);
      }
      return items;
    }

    try {
      let title = options.title;
      let project = options.area;
      let owner = options.owner;
      let priority = options.priority;
      let dueDate = options.due;
      let definitionOfDone = [];

      if (options.interactive !== false) {
        if (!title) title = await ask('Title');
        if (!title) { console.error('Title is required.'); process.exitCode = 1; return; }
        if (!owner) owner = await ask('Owner');
        definitionOfDone = await askList('Definition of done (DoD)');
        if (definitionOfDone.length === 0) {
          definitionOfDone = ['TODO: define definition of done'];
        }
      } else {
        if (!title) { console.error('--title is required in non-interactive mode.'); process.exitCode = 1; return; }
        definitionOfDone = ['TODO: define definition of done'];
      }

      const result = scaffoldTaskFile({
        repoRoot,
        title,
        project: project || null,
        owner: owner || null,
        priority: priority !== 'plan' ? priority : null,
        status: 'ready',
        definitionOfDone,
        dueDate: dueDate || null,
        iteration: options.iteration || currentIteration(),
      });

      console.log(`\nCreated: ${result.relativePath}`);
      console.log(`     ID: ${result.id}`);
      console.log(`\nRun \`pnpm hey validate\` to check.`);
    } finally {
      rl.close();
    }
  });

task
  .command('ack')
  .description('Record that the assignee has acknowledged a task without changing lifecycle status')
  .requiredOption('--task <taskId>', 'Task ID to acknowledge')
  .option('--by <member>', 'Acknowledging member (defaults to $MEMBER)')
  .option('--note <note>', 'Optional acknowledgement note')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const tracker = new MarkdownTracker({ repoRoot });
      const by = options.by ?? process.env.MEMBER ?? null;
      if (!by) {
        throw new Error('Acknowledgement requires --by or MEMBER in .env');
      }

      const acknowledged = tracker.acknowledgeIssue(options.task, {
        by,
        note: options.note ?? null,
      });
      buildIndexes(repoRoot);

      console.log(JSON.stringify({
        acknowledged: true,
        task_id: options.task,
        acknowledged_by: acknowledged.by,
        acknowledged_at: acknowledged.at,
        note: acknowledged.note ?? null,
      }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }, null, 2));
      process.exitCode = 1;
    }
  });

task
  .command('claim')
  .description('Move a planned or ready task into doing')
  .requiredOption('--task <taskId>', 'Task ID to claim')
  .option('--by <member>', 'Claiming member (defaults to $MEMBER)')
  .option('--note <note>', 'Optional claim note')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const manifest = loadManifest(repoRoot);
      const entry = manifest.find((m) => m.type === 'task' && m.id === options.task);
      if (!entry) throw new Error(`Task not found: ${options.task}`);

      const claimable = new Set(['plan', 'ready']);
      if (!claimable.has(entry.status)) {
        throw new Error(`Task status "${entry.status}" cannot be claimed`);
      }

      const filePath = resolve(repoRoot, entry.path);
      const contentRoot = resolve(repoRoot, 'content');
      const artifact = parseArtifact(filePath, contentRoot);
      artifact.frontmatter.status = 'doing';
      artifact.frontmatter.iteration = artifact.frontmatter.iteration ?? currentIteration();
      artifact.frontmatter.updated_at = new Date().toISOString().slice(0, 10);
      writeArtifact(filePath, artifact.frontmatter, artifact.body);

      const tracker = new MarkdownTracker({ repoRoot });
      const by = options.by ?? process.env.MEMBER ?? 'agent';
      const note = options.note ? `: ${options.note}` : '';
      tracker.createComment(options.task, `Claimed by ${by}${note}`);
      buildIndexes(repoRoot);

      console.log(JSON.stringify({
        claimed: true,
        task_id: options.task,
        claimed_by: by,
        status: 'doing',
      }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }, null, 2));
      process.exitCode = 1;
    }
  });

task
  .command('plan')
  .description('Set or clear a task\'s x_planned_date — the weekday it is scheduled for inside its iteration')
  .requiredOption('--task <taskId>', 'Task ID to plan')
  .option('--date <date>', 'Weekday to schedule (YYYY-MM-DD), must fall inside the task\'s iteration')
  .option('--clear', 'Remove x_planned_date, returning the task to the iteration\'s unplanned pool')
  .action((options) => {
    try {
      if (!options.clear && !options.date) {
        throw new Error('pass --date <YYYY-MM-DD> or --clear');
      }
      if (options.clear && options.date) {
        throw new Error('--date and --clear are mutually exclusive');
      }

      buildIndexes(repoRoot);
      const manifest = loadManifest(repoRoot);
      const entry = manifest.find((m) => m.type === 'task' && m.id === options.task);
      if (!entry) throw new Error(`Task not found: ${options.task}`);

      const filePath = resolve(repoRoot, entry.path);
      const contentRoot = resolve(repoRoot, 'content');
      const artifact = parseArtifact(filePath, contentRoot);
      const previous = artifact.frontmatter.x_planned_date ?? null;

      if (options.clear) {
        // A missed plan carries no alarm — it returns to the unplanned pool.
        delete artifact.frontmatter.x_planned_date;
      } else {
        const check = validatePlannedDate({
          date: options.date,
          iteration: artifact.frontmatter.iteration ?? null,
          status: artifact.frontmatter.status ?? null,
        });
        if (!check.ok) throw new Error(check.error);
        artifact.frontmatter.x_planned_date = check.date;
      }

      artifact.frontmatter.updated_at = new Date().toISOString().slice(0, 10);
      writeArtifact(filePath, artifact.frontmatter, artifact.body);
      buildIndexes(repoRoot);

      console.log(JSON.stringify({
        planned: !options.clear,
        task_id: options.task,
        iteration: artifact.frontmatter.iteration ?? null,
        previous_planned_date: previous,
        x_planned_date: artifact.frontmatter.x_planned_date ?? null,
      }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }, null, 2));
      process.exitCode = 1;
    }
  });

task
  .command('status')
  .description('Set a task\'s lifecycle status directly (board status picker); logs the change under ## Agent Log')
  .requiredOption('--task <taskId>', 'Task ID to update')
  .requiredOption('--to <status>', `New status: ${[...TASK_STATUS_VALUES].join(' | ')}`)
  .option('--by <member>', 'Member making the change (defaults to $MEMBER)')
  .option('--note <note>', 'Optional note recorded with the change')
  .action((options) => {
    try {
      if (!TASK_STATUS_VALUES.has(options.to)) {
        throw new Error(`status must be one of: ${[...TASK_STATUS_VALUES].join(', ')}`);
      }

      buildIndexes(repoRoot);
      const manifest = loadManifest(repoRoot);
      const entry = manifest.find((m) => m.type === 'task' && m.id === options.task);
      if (!entry) throw new Error(`Task not found: ${options.task}`);

      const filePath = resolve(repoRoot, entry.path);
      const contentRoot = resolve(repoRoot, 'content');
      const artifact = parseArtifact(filePath, contentRoot);
      const previous = artifact.frontmatter.status ?? null;
      if (previous === options.to) {
        console.log(JSON.stringify({ changed: false, task_id: options.task, status: previous }, null, 2));
        return;
      }

      artifact.frontmatter.status = options.to;
      // ready/blocked/doing tasks must declare an iteration (frontmatter schema).
      if (['ready', 'blocked', 'doing'].includes(options.to)) {
        artifact.frontmatter.iteration = artifact.frontmatter.iteration ?? currentIteration();
      }
      artifact.frontmatter.updated_at = new Date().toISOString().slice(0, 10);
      writeArtifact(filePath, artifact.frontmatter, artifact.body);

      const tracker = new MarkdownTracker({ repoRoot });
      const by = options.by ?? process.env.MEMBER ?? 'agent';
      const note = options.note ? `: ${options.note}` : '';
      tracker.createComment(options.task, `Status ${previous ?? 'none'} -> ${options.to} by ${by}${note}`);
      buildIndexes(repoRoot);

      console.log(JSON.stringify({
        changed: true,
        task_id: options.task,
        previous_status: previous,
        status: options.to,
        by,
      }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }, null, 2));
      process.exitCode = 1;
    }
  });

loop
  .command('health')
  .description('Backlog health under the three-layer model: iteration commitment vs cap, plus the digest heartbeat')
  .option('--member <member>', 'Restrict to one member')
  .option('--json', 'Emit JSON')
  .action((options) => {
    const heartbeat = loopHealth.checkDigestHeartbeat(repoRoot);
    const health = loopHealth.buildBacklogHealth(repoRoot, { member: options.member ?? null });
    if (options.json) {
      console.log(JSON.stringify({ heartbeat, health }, null, 2));
      return;
    }
    console.log(`Backlog health — ${health.iteration} (commitment cap ${health.cap} per member)\n`);
    for (const row of health.rows) {
      const cov = row.planned_coverage === null ? 'n/a' : `${Math.round(row.planned_coverage * 100)}%`;
      const flag = row.within_cap ? '' : `  <-- ${row.over_cap} OVER CAP`;
      console.log(`  ${row.member.padEnd(14)} committed ${String(row.committed).padStart(3)}/${health.cap}  backlog ${String(row.backlog).padStart(3)}  planned ${cov.padStart(4)}  slip>=${loopHealth.SLIP_THRESHOLD} ${row.slipped_at_threshold}${flag}`);
    }
    console.log(`\nDigest heartbeat — budget 1 day, newest acceptable ${heartbeat.oldest_acceptable}`);
    if (heartbeat.stale.length === 0) {
      console.log('  All opted-in members current.');
    } else {
      for (const row of heartbeat.stale) {
        console.log(row.last_digest === null
          ? `  ${row.member}: STALLED — no daily log has ever carried a digest section`
          : `  ${row.member}: STALLED — last digest ${row.last_digest} (${row.days_stale}d ago)`);
      }
    }
    console.log('\nThe number to hold is committed vs cap. Planned coverage is a diagnostic —');
    console.log('x_planned_date is an optional override, not a requirement.');
  });

const inbox = program.command('inbox').description('Optional inbox workflow for raw intake before promotion');

inbox
  .command('capture')
  .description('Capture raw input into a workspace inbox')
  .requiredOption('--workspace <member>', 'Workspace member')
  .requiredOption('--title <title>', 'Inbox item title')
  .requiredOption('--body <body>', 'Raw input body')
  .option('--source <source>', 'Source hint, e.g. slack://...')
  .action((options) => {
    const { item, path } = captureInboxItem({
      repoRoot,
      workspace: options.workspace,
      title: options.title,
      body: options.body,
      source: options.source ?? null
    });

    console.log(JSON.stringify({
      captured: true,
      id: item.id,
      path: path.replace(`${repoRoot}/`, '')
    }, null, 2));
  });

inbox
  .command('send')
  .description('Send an inbox item from one member to another')
  .requiredOption('--from <member>', 'Sender member name')
  .requiredOption('--to <member>', 'Recipient member name (or @all to broadcast)')
  .requiredOption('--title <title>', 'Message title')
  .option('--body <body>', 'Message body')
  .option('--task-ref <taskId>', 'Related task ID')
  .action((options) => {
    const result = sendInboxItem({
      repoRoot,
      from: options.from,
      to: options.to,
      title: options.title,
      body: options.body ?? '',
      taskRef: options.taskRef ?? null,
    });

    if (result.broadcastId) {
      console.log(JSON.stringify({
        broadcast: true,
        broadcastId: result.broadcastId,
        delivered: result.results.length,
        recipients: result.results.map(r => ({
          id: r.item.id,
          workspace: r.item.workspace,
          path: r.path.replace(`${repoRoot}/`, ''),
        })),
      }, null, 2));
    } else {
      console.log(JSON.stringify({
        sent: true,
        id: result.item.id,
        to: options.to,
        path: result.path.replace(`${repoRoot}/`, ''),
      }, null, 2));
    }
  });

inbox
  .command('list')
  .description('List inbox items for a workspace')
  .requiredOption('--workspace <member>', 'Workspace member')
  .option('--all', 'Include read, promoted, and discarded items')
  .option('--status <status>', 'Filter by status: open, read, promoted, discarded')
  .option('--no-task-check', 'Skip linked task status cross-check for x_task_ref items')
  .action((options) => {
    const items = listInboxItems({
      repoRoot,
      workspace: options.workspace,
      status: options.status ?? null,
      includeAll: Boolean(options.all),
      includeTaskStatus: Boolean(options.taskCheck)
    });

    console.log(JSON.stringify(items, null, 2));
  });

inbox
  .command('show')
  .description('Show one inbox item')
  .requiredOption('--workspace <member>', 'Workspace member')
  .requiredOption('--item <id>', 'Inbox item ID')
  .action((options) => {
    const item = getInboxItem({
      repoRoot,
      workspace: options.workspace,
      itemId: options.item
    });

    console.log(JSON.stringify(item, null, 2));
  });

inbox
  .command('ack')
  .description('Mark an inbox item as read and move it out of the open queue')
  .requiredOption('--workspace <member>', 'Workspace member')
  .requiredOption('--item <id>', 'Inbox item ID')
  .option('--note <note>', 'Acknowledgement note')
  .action((options) => {
    const item = acknowledgeInboxItem({
      repoRoot,
      workspace: options.workspace,
      itemId: options.item,
      context: {
        command: 'inbox ack',
        ...(options.note ? { note: options.note } : {}),
      }
    });

    console.log(JSON.stringify({
      acknowledged: true,
      id: item.id,
      status: item.status
    }, null, 2));
  });

inbox
  .command('reply')
  .description('Reply to an inbox item and auto-ack the original')
  .requiredOption('--workspace <member>', 'Replying member (yours)')
  .requiredOption('--item <id>', 'Inbox item ID being replied to')
  .requiredOption('--body <body>', 'Reply body')
  .option('--title <title>', 'Override reply title (defaults to "Re: <original>")')
  .action((options) => {
    const { sent, recipient } = replyToInboxItem({
      repoRoot,
      workspace: options.workspace,
      itemId: options.item,
      body: options.body,
      title: options.title ?? null,
    });

    console.log(JSON.stringify({
      replied: true,
      from: options.workspace,
      to: recipient,
      reply_id: sent.item.id,
      reply_path: sent.path,
      original_id: options.item,
    }, null, 2));
  });

inbox
  .command('discard')
  .description('Discard an inbox item without promoting it')
  .requiredOption('--workspace <member>', 'Workspace member')
  .requiredOption('--item <id>', 'Inbox item ID')
  .option('--reason <reason>', 'Discard reason')
  .action((options) => {
    const item = discardInboxItem({
      repoRoot,
      workspace: options.workspace,
      itemId: options.item,
      reason: options.reason ?? null
    });

    console.log(JSON.stringify({
      discarded: true,
      id: item.id,
      reason: item.discard_reason ?? null
    }, null, 2));
  });

inbox
  .command('flag-gap')
  .description('Flag stale, missing, or drifted team knowledge/skills for curator or domain-owner review')
  .option('--from <member>', 'Sender member name (defaults to $MEMBER from .env)')
  .option('--to <member>', 'Curator recipient (defaults to curator -> system)', 'curator')
  .requiredOption('--title <title>', 'Short gap summary')
  .requiredOption('--kind <kind>', 'Gap kind (stale-doc, missing-rule, schema-drift, skill-fix)')
  .requiredOption('--target <target>', 'Target artifact ID, repo-relative path, or skill name')
  .requiredOption('--observed <text>', 'Sanitized factual mismatch or missing rule (no raw private prompts)')
  .option('--suggested <text>', 'Proposed wording or fix')
  .option('--evidence <ref>', 'Supporting file:line, commit hash, endpoint, or command')
  .option('--task-ref <taskId>', 'Related task ID')
  .option('--task <taskId>', 'Alias for --task-ref')
  .option('--reply', 'Request an inbox reply receipt when curation completes')
  .action(async (options) => {
    const { flagKnowledgeGap } = await import('./lib/inbox.mjs');
    const sender = options.from || process.env.MEMBER;
    if (!sender) {
      console.error('error: --from <member> is required when MEMBER is not set in .env');
      process.exitCode = 1;
      return;
    }
    const result = flagKnowledgeGap({
      repoRoot,
      from: sender,
      to: options.to,
      title: options.title,
      kind: options.kind,
      target: options.target,
      observed: options.observed,
      suggested: options.suggested ?? null,
      evidence: options.evidence ?? null,
      taskRef: options.taskRef ?? options.task ?? null,
      reply: Boolean(options.reply),
    });

    const resolvedTo = resolveMemberAlias(repoRoot, options.to);
    const systemMember = resolveSystemMember(repoRoot);
    console.log(JSON.stringify({
      flagged: true,
      id: result.item.id,
      from: sender,
      to: resolvedTo,
      kind: options.kind,
      target: options.target,
      ...(resolvedTo === systemMember ? { cmd: 'curate-knowledge' } : {}),
      path: result.path.replace(`${repoRoot}/`, ''),
    }, null, 2));
  });

inbox
  .command('promote')
  .description('Promote an inbox item into a structured artifact')
  .requiredOption('--workspace <member>', 'Source workspace member')
  .requiredOption('--item <id>', 'Inbox item ID')
  .requiredOption('--type <type>', 'Artifact type: task, decision, meeting, playbook, note, initiative (goal is human-set only)')
  .option('--title <title>', 'Artifact title override')
  .option('--area <area>', 'Area name')
  .option('--owner <owner>', 'Owner')
  .option('--status <status>', 'Status (default: ready for task, active for other types)')
  .option('--priority <priority>', 'Priority (do, plan, routine, drop)')
  .option('--due <date>', 'Due date (YYYY-MM-DD)')
  .option('--iteration <iteration>', 'Iteration (e.g. 2026-W10)')
  .option('--field <fields...>', 'Extra fields as key=value pairs')
  .option('--target-workspace <member>', 'Promote into a workspace instead of content/')
  .action((options) => {
    const extraFields = parseExtraFields(options.field);
    if (options.area) extraFields.area = options.area;
    if (options.owner) extraFields.owner = options.owner;
    const defaultStatus = options.type === 'task' ? 'ready' : 'active';
    extraFields.status = options.status ?? defaultStatus;
    if (options.priority) extraFields.priority = options.priority;
    if (options.due) extraFields.due_date = options.due;
    if (options.iteration) extraFields.iteration = options.iteration;
    if (options.type === 'task' && !extraFields.iteration && ['ready', 'blocked', 'doing'].includes(extraFields.status)) {
      extraFields.iteration = currentIteration();
    }
    if (options.type === 'task' && !extraFields.definition_of_done) {
      extraFields.definition_of_done = ['TODO: define definition of done'];
    }

    const result = promoteInboxItem({
      repoRoot,
      workspace: options.workspace,
      itemId: options.item,
      type: options.type,
      title: options.title,
      extraFields,
      targetWorkspace: options.targetWorkspace ?? null
    });

    console.log(JSON.stringify({
      promoted: true,
      inbox_item_id: result.item.id,
      artifact_id: result.artifact.id,
      artifact_path: result.artifact.path
    }, null, 2));
  });

const inboxSlack = inbox.command('slack').description('Slack delivery for inbox items');

inboxSlack
  .command('notify')
  .description('Poll all member inboxes and DM new items via Slack')
  .action(async () => {
    try {
      const { existsSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const { WebClient } = await import('@slack/web-api');
      const {
        InboxNotifier,
      } = await import('../workspace/system/external-activity-runtime/lib/inbox-notifier.mjs');
      const {
        loadEnvFile,
        loadExternalActivityRuntimeConfig,
      } = await import('../workspace/system/external-activity-runtime/lib/config.mjs');

      for (const envPath of [
        resolve(repoRoot, '.env'),
        resolveSystemWorkspaceDir(repoRoot, 'external-activity-runtime', '.env'),
      ]) {
        if (existsSync(envPath)) loadEnvFile(envPath);
      }

      if (!process.env.SLACK_BOT_TOKEN) {
        throw new Error('Missing SLACK_BOT_TOKEN');
      }

      const config = loadExternalActivityRuntimeConfig(repoRoot);
      const webClient = new WebClient(process.env.SLACK_BOT_TOKEN);
      const notifier = new InboxNotifier({ repoRoot, config, webClient });
      const deliveries = await notifier.pollAndNotify();
      console.log(JSON.stringify({ deliveries, count: deliveries.length }, null, 2));
    } catch (error) {
      console.error(`Inbox Slack notify failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

inboxSlack
  .command('digest')
  .description('Send per-member inbox summary DMs')
  .action(async () => {
    try {
      const { existsSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const { WebClient } = await import('@slack/web-api');
      const {
        InboxNotifier,
      } = await import('../workspace/system/external-activity-runtime/lib/inbox-notifier.mjs');
      const {
        loadEnvFile,
        loadExternalActivityRuntimeConfig,
      } = await import('../workspace/system/external-activity-runtime/lib/config.mjs');

      for (const envPath of [
        resolve(repoRoot, '.env'),
        resolveSystemWorkspaceDir(repoRoot, 'external-activity-runtime', '.env'),
      ]) {
        if (existsSync(envPath)) loadEnvFile(envPath);
      }

      if (!process.env.SLACK_BOT_TOKEN) {
        throw new Error('Missing SLACK_BOT_TOKEN');
      }

      const config = loadExternalActivityRuntimeConfig(repoRoot);
      const webClient = new WebClient(process.env.SLACK_BOT_TOKEN);
      const notifier = new InboxNotifier({ repoRoot, config, webClient });
      const digests = await notifier.sendAllDigests();
      console.log(JSON.stringify({ digests, count: digests.length }, null, 2));
    } catch (error) {
      console.error(`Inbox Slack digest failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

task
  .command('list')
  .description('List tasks from the manifest')
  .option('--status <status>', 'Filter by status')
  .option('--owner <owner>', 'Filter by owner')
  .option('--area <area>', 'Filter by area')
  .option('--iteration <iteration>', 'Filter by iteration')
  .action((options) => {
    ensureManifestFreshForRead('hey task list');
    const manifest = loadManifest(repoRoot);
    let tasks = manifest.filter((item) => item.type === 'task');

    if (options.status) tasks = tasks.filter((t) => t.status === options.status);
    if (options.owner) tasks = tasks.filter((t) => t.owner === options.owner);
    if (options.area) tasks = tasks.filter((t) => t.area === options.area);
    if (options.iteration) tasks = tasks.filter((t) => t.iteration === options.iteration);

    if (tasks.length === 0) {
      console.log('No tasks found.');
      return;
    }

    console.log(`\n  ${'ID'.padEnd(30)} ${'Status'.padEnd(10)} ${'Pri'.padEnd(4)} ${'Owner'.padEnd(12)} Title`);
    console.log(`  ${'─'.repeat(30)} ${'─'.repeat(10)} ${'─'.repeat(4)} ${'─'.repeat(12)} ${'─'.repeat(30)}`);
    for (const t of tasks) {
      const status = (t.status ?? 'none').padEnd(10);
      const pri = (t.priority ?? '-').padEnd(4);
      const owner = (t.owner ?? '-').padEnd(12);
      console.log(`  ${t.id.padEnd(30)} ${status} ${pri} ${owner} ${t.title}`);
    }
    console.log(`\n  ${tasks.length} task(s)\n`);
  });

program
  .command('stats')
  .description('Quick manifest summary')
  .action(() => {
    const manifest = loadManifest(repoRoot);
    const counts = {};
    for (const item of manifest) {
      counts[item.type] = (counts[item.type] ?? 0) + 1;
    }
    console.log(JSON.stringify({ total: manifest.length, by_type: counts }, null, 2));
  });

const log = program.command('log').description('Workspace log hygiene and summaries');

log
  .command('stats')
  .description('Show raw log and summary volume by workspace')
  .action(() => {
    console.log(JSON.stringify(logStats(repoRoot), null, 2));
  });

log
  .command('scaffold')
  .description("Create or refresh the marker-scoped Auto scaffold section of a member's daily log (pastward facts only)")
  .requiredOption('--member <member>', 'Workspace member')
  .option('--date <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      buildIndexes(repoRoot);
      const scaffold = buildLogScaffold(repoRoot, {
        member: options.member,
        date: options.date ?? null,
      });
      const section = renderScaffoldSection(scaffold);
      const result = applyLogScaffold(repoRoot, {
        member: scaffold.member,
        date: scaffold.date,
        section,
      });

      if (options.json) {
        console.log(JSON.stringify({ ...scaffold, ...result }, null, 2));
        return;
      }
      console.log(`${result.created ? 'Created' : result.replaced ? 'Refreshed scaffold in' : 'Appended scaffold to'} ${result.path}`);
      console.log(`Commits: ${scaffold.commits.length} · Agent runs: ${scaffold.runs.length} · Tasks touched: ${scaffold.tasks_touched.length}`);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    }
  });

log
  .command('compact')
  .description('Generate additive workspace log summaries for completed periods')
  .option('--member <member>', 'Compact logs for one workspace member')
  .option('--all', 'Compact logs for every workspace that has logs')
  .option('--force', 'Regenerate existing summary files')
  .option('--dry-run', 'Return what would be written without writing files')
  .option('--today <date>', 'Override today for deterministic runs (YYYY-MM-DD)')
  .option('--json', 'Output raw JSON')
  .action((options) => {
    if (options.member && options.all) {
      console.error('Use either --member or --all, not both.');
      process.exitCode = 1;
      return;
    }

    const members = options.all
      ? listMembers(repoRoot)
      : [options.member ?? process.env.MEMBER].filter(Boolean);

    if (members.length === 0) {
      console.error('No workspace member resolved. Use --member <name> or --all.');
      process.exitCode = 1;
      return;
    }

    const results = members.map((member) => compactLogs({
      repoRoot,
      member,
      force: Boolean(options.force),
      dryRun: Boolean(options.dryRun),
      today: options.today ?? null,
    }));

    if (options.json) {
      console.log(JSON.stringify(results, null, 2));
      return;
    }

    for (const result of results) {
      console.log(`\n=== LOG COMPACT: ${result.member} ===`);
      if (result.message) {
        console.log(result.message);
        continue;
      }
      console.log(`Created: ${result.created.length}`);
      console.log(`Skipped: ${result.skipped.length}`);
      for (const entry of result.created) {
        console.log(`  + [${entry.tier}] ${entry.key} -> ${entry.path}`);
      }
      for (const path of result.skipped) {
        console.log(`  = ${path}`);
      }
    }
    console.log('');
  });

program
  .command('assess')
  .description('Team progress assessment across time horizons')
  .option('--period <period>', 'daily|weekly|monthly|quarterly', 'weekly')
  .option('--iteration <iteration>', 'Restrict task views to one iteration, e.g. 2026-W10')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    let result;
    try {
      const major = Number(process.versions.node.split('.')[0]);
      if (major < 22) {
        throw new Error("Node 22+ required for 'assess' (uses builtin node:sqlite). Upgrade Node or run 'hey validate' and 'hey index build' only.");
      }
      const { buildCatalogDatabase } = await import('./lib/catalog-db.mjs');
      const { runAssess } = await import('./lib/assess.mjs');
      buildIndexes(repoRoot);
      buildCatalogDatabase(repoRoot);
      result = runAssess(repoRoot, { period: options.period, iteration: options.iteration ?? null });
    } catch (err) {
      console.error(err.message);
      process.exitCode = 1;
      return;
    }

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
      return;
    }

    const w = result.window;
    console.log(`\n=== TEAM ASSESSMENT (${result.period}) ===`);
    console.log(`Period: ${w.from} → ${w.to}\n`);
    if (result.iteration) {
      console.log(`Iteration: ${result.iteration}\n`);
    }

    // Progress
    console.log(`--- Progress ---`);
    console.log(`  Tasks completed: ${result.progress.completed.length}`);
    for (const t of result.progress.completed) {
      console.log(`    ${t.id} — ${t.title} (${t.owner ?? 'unassigned'})`);
    }
    console.log(`  Artifacts created: ${result.progress.created.length}`);
    console.log(`  Decisions made: ${result.progress.decisions.length}`);
    for (const d of result.progress.decisions) {
      console.log(`    ${d.id} — ${d.title}`);
    }

    // Current state
    console.log(`\n--- Current State ---`);
    console.log(`  Active tasks: ${result.current.active.length}`);
    console.log(`  In progress: ${result.current.in_progress.length}`);
    console.log(`  Blocked: ${result.current.blocked.length}`);
    for (const t of result.current.blocked) {
      console.log(`    ${t.id} — ${t.title} (${t.owner ?? 'unassigned'})`);
    }
    if (result.current.overdue.length > 0) {
      console.log(`  Overdue: ${result.current.overdue.length}`);
      for (const t of result.current.overdue) {
        console.log(`    ${t.id} — ${t.title} (due: ${t.due_date})`);
      }
    }

    // Ahead
    console.log(`\n--- Ahead ---`);
    if (result.ahead.upcoming_due.length > 0) {
      console.log(`  Upcoming deadlines: ${result.ahead.upcoming_due.length}`);
      for (const t of result.ahead.upcoming_due) {
        console.log(`    ${t.id} — ${t.title} (due: ${t.due_date})`);
      }
    }
    console.log(`  By area:`);
    for (const [proj, count] of Object.entries(result.ahead.by_area)) {
      console.log(`    ${proj || '(none)'}: ${count} active`);
    }
    console.log(`  By owner:`);
    for (const [owner, count] of Object.entries(result.ahead.by_owner)) {
      console.log(`    ${owner || '(unassigned)'}: ${count} active`);
    }
    if (result.ahead.unassigned.length > 0) {
      console.log(`  Unassigned tasks: ${result.ahead.unassigned.length}`);
      for (const t of result.ahead.unassigned) {
        console.log(`    ${t.id} — ${t.title}`);
      }
    }

    // Health
    const h = result.health;
    console.log(`\n--- Health ---`);
    console.log(`  Validation: ${h.validation_errors} error(s), ${h.validation_warnings} warning(s)`);

    console.log('');
  });

// --- Work helpers ---

function createTrackerFromConfig(areaFilter) {
  const loader = new WorkflowLoader(repoRoot);
  const cfg = loader.config;
  const baseOwners = cfg.tracker?.dispatchable_owners ?? ['agent'];
  const member = process.env.MEMBER;
  const dispatchableOwners = member && !baseOwners.includes(member)
    ? [...baseOwners, member]
    : baseOwners;
  const tracker = new MarkdownTracker({
    repoRoot,
    activeStates: cfg.tracker?.active_states ?? ['ready'],
    terminalStates: cfg.tracker?.terminal_states ?? ['done', 'archived'],
    dispatchableOwners,
    dispatchableTags: cfg.tracker?.dispatchable_tags ?? [],
    areaFilter: areaFilter ?? cfg.tracker?.area_filter ?? null
  });
  const workspace = new WorkspaceManager({
    repoRoot,
    workspaceRoot: cfg.workspace?.root ?? '.hey/orch/workspaces',
    hooks: cfg.hooks ?? {},
    hookTimeoutMs: cfg.hooks?.timeout_ms ?? 60000
  });
  return { loader, tracker, workspace };
}

function findRunAttempt(taskId, status) {
  const runsDir = resolve(repoRoot, '.hey', 'orch', 'runs');
  if (!existsSync(runsDir)) return null;
  for (const dir of readdirSync(runsDir).reverse()) {
    const attemptPath = resolve(runsDir, dir, 'attempt.json');
    if (!existsSync(attemptPath)) continue;
    const attempt = JSON.parse(readFileSync(attemptPath, 'utf8'));
    if (attempt.task_id === taskId && (!status || attempt.status === status)) {
      return { path: attemptPath, data: attempt, runId: dir };
    }
  }
  return null;
}

function updateRunAttempt(attemptPath, updates) {
  const data = JSON.parse(readFileSync(attemptPath, 'utf8'));
  Object.assign(data, updates);
  writeFileSync(attemptPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

// --- Work command group ---

const work = program.command('work').description('Agent work lifecycle commands');

work
  .command('candidates')
  .description('List dispatchable candidate tasks')
  .option('--area <area>', 'Filter by area')
  .option('--json', 'Output JSON array')
  .action((options) => {
    buildIndexes(repoRoot);
    const { tracker } = createTrackerFromConfig(options.area);
    const candidates = tracker.fetchCandidateIssues();

    if (options.json) {
      console.log(JSON.stringify(candidates, null, 2));
      return;
    }

    if (candidates.length === 0) {
      console.log('No candidate tasks found.');
      return;
    }

    console.log(`\n  ${'ID'.padEnd(30)} ${'Pri'.padEnd(4)} ${'Owner'.padEnd(12)} Title`);
    console.log(`  ${'─'.repeat(30)} ${'─'.repeat(4)} ${'─'.repeat(12)} ${'─'.repeat(30)}`);
    for (const c of candidates) {
      const pri = String(c.priority ?? '-').padEnd(4);
      const owner = (c.owner ?? '-').padEnd(12);
      console.log(`  ${c.id.padEnd(30)} ${pri} ${owner} ${c.title}`);
    }
    console.log(`\n  ${candidates.length} candidate(s)\n`);
  });

work
  .command('claim')
  .description('Claim the next (or specific) candidate task')
  .option('--task <taskId>', 'Claim a specific task by ID')
  .option('--next', 'Claim the highest-priority candidate (default)')
  .action(async (options) => {
    try {
      buildIndexes(repoRoot);
      const { tracker, workspace } = createTrackerFromConfig();
      const candidates = tracker.fetchCandidateIssues();

      if (candidates.length === 0) {
        console.log(JSON.stringify({ error: 'No candidate tasks available' }));
        process.exitCode = 1;
        return;
      }

      let candidate;
      if (options.task) {
        candidate = candidates.find((c) => c.id === options.task);
        if (!candidate) {
          console.log(JSON.stringify({ error: `Task not found in candidates: ${options.task}` }));
          process.exitCode = 1;
          return;
        }
      } else {
        candidate = candidates[0];
      }

      const issue = tracker.hydrateIssue(candidate);

      // Create workspace (git worktree)
      let ws = null;
      try {
        ws = workspace.ensureWorkspace(issue);
      } catch (err) {
        console.error(`Warning: workspace creation failed: ${err.message}`);
      }

      tracker.updateIssueState(issue.id, 'doing');
      buildIndexes(repoRoot);

      const id = runId();
      const runDir = resolve(repoRoot, '.hey', 'orch', 'runs', id);
      mkdirSync(runDir, { recursive: true });
      const attempt = {
        task_id: issue.id,
        title: issue.title,
        claimed_at: new Date().toISOString(),
        status: 'in_progress',
        main_repo_root: repoRoot,
        workspace_path: ws?.path ?? null
      };
      writeFileSync(resolve(runDir, 'attempt.json'), JSON.stringify(attempt, null, 2) + '\n', 'utf8');

      tracker.createComment(issue.id, 'Claimed by agent');

      console.log(JSON.stringify({ ...issue, workspace_path: ws?.path ?? null }, null, 2));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

work
  .command('complete')
  .description('Mark a task as done')
  .requiredOption('--task <taskId>', 'Task ID to complete')
  .option('--summary <text>', 'Completion summary')
  .action(async (options) => {
    try {
      const { tracker, workspace } = createTrackerFromConfig();
      tracker.updateIssueState(options.task, 'done');
      buildIndexes(repoRoot);

      // Run after_complete hook (push + create PR)
      const run = findRunAttempt(options.task, 'in_progress');
      let prUrl = null;
      if (run?.data?.workspace_path) {
        try {
          const result = await workspace.runAfterCompleteHook(
            { identifier: options.task, id: options.task, title: run.data.title ?? options.task },
            { path: run.data.workspace_path }
          );
          prUrl = result.pr_url;
        } catch (err) {
          console.error(`Warning: after_complete hook failed: ${err.message}`);
        }
      }

      const comment = options.summary
        ? `Completed: ${options.summary}`
        : 'Completed by agent';
      tracker.createComment(options.task, comment);

      if (run) {
        updateRunAttempt(run.path, { status: 'completed', completed_at: new Date().toISOString() });
      }

      console.log(JSON.stringify({ ok: true, task_id: options.task, status: 'completed', pr_url: prUrl }));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

work
  .command('fail')
  .description('Mark a task as failed and return it to ready')
  .requiredOption('--task <taskId>', 'Task ID to fail')
  .requiredOption('--reason <text>', 'Failure reason')
  .action(async (options) => {
    try {
      const { tracker } = createTrackerFromConfig();
      tracker.updateIssueState(options.task, 'ready');
      buildIndexes(repoRoot);

      tracker.createComment(options.task, `Failed: ${options.reason}`);

      const run = findRunAttempt(options.task, 'in_progress');
      if (run) {
        updateRunAttempt(run.path, { status: 'failed', failed_at: new Date().toISOString(), reason: options.reason });
      }

      console.log(JSON.stringify({ ok: true, task_id: options.task, status: 'failed' }));
    } catch (err) {
      console.log(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

work
  .command('current')
  .description('Show currently in-progress run attempt')
  .action(() => {
    const runs = listRunAttempts(repoRoot, { status: 'in_progress', limit: 1 });
    console.log(JSON.stringify({ current: runs[0] ?? null }, null, 2));
  });

work
  .command('runs')
  .description('List recent run attempts')
  .option('--limit <n>', 'Max runs to show', '10')
  .option('--task <taskId>', 'Filter by task ID')
  .option('--status <status>', 'Filter by run status')
  .action((options) => {
    const runs = listRunAttempts(repoRoot, {
      limit: Number(options.limit),
      taskId: options.task ?? null,
      status: options.status ?? null,
    });
    console.log(JSON.stringify(runs, null, 2));
  });

work
  .command('workflow')
  .description('Show WORKFLOW.md config or render prompt for a task')
  .option('--render', 'Render prompt template for the given task')
  .option('--task <taskId>', 'Task ID to render prompt for (requires --render)')
  .action((options) => {
    const { loader, tracker } = createTrackerFromConfig();

    if (options.render) {
      if (!options.task) {
        console.error('--task <taskId> is required with --render');
        process.exitCode = 1;
        return;
      }
      buildIndexes(repoRoot);
      const candidates = tracker.fetchCandidateIssues();
      const candidate = candidates.find((c) => c.id === options.task)
        ?? { id: options.task, path: null };

      let issue;
      try {
        issue = candidate.path ? tracker.hydrateIssue(candidate) : candidate;
      } catch {
        issue = candidate;
      }

      console.log(loader.renderPrompt(issue));
      return;
    }

    console.log(JSON.stringify(loader.config, null, 2));
  });

// ── Activity pipeline CLI ──────────────────────────────────────────────────────

const activity = program.command('activity').description('External activity pipeline operations');

activity
  .command('poll <source>')
  .description('Poll a source for new events (slack, confluence, drive, github, meeting)')
  .action(async (source) => {
    try {
      const result = (process.env.SYSTEM_ACTIVITY_BATCH_NO_GIT_SYNC === '1' || process.env.FISHER_ACTIVITY_BATCH_NO_GIT_SYNC === '1')
        ? await (async () => {
            const { pollOnlySource } = await import('./lib/activity-runner.mjs');
            return pollOnlySource({ repoRoot, source });
          })()
        : await pollSource({ repoRoot, source });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Poll failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('prepare-candidates')
  .description('Prepare candidates from recent events — returns unmatched items for agent classification')
  .action(async () => {
    try {
      const result = await prepareCandidates({ repoRoot });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Prepare failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('finalize-candidates')
  .description('Finalize agent classification decisions into candidates')
  .requiredOption('--data <json>', 'JSON string with { decisions: [...] }')
  .action(async (options) => {
    try {
      const result = await finalizeCandidatesFromAgent({ repoRoot, decisionsJson: options.data });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Finalize failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('candidates')
  .description('List activity candidates')
  .option('--status <status>', 'Filter by status (open, applied, rejected, superseded)')
  .action((options) => {
    const candidates = getActivityCandidates({ repoRoot, status: options.status ?? null });
    console.log(JSON.stringify(candidates, null, 2));
  });

activity
  .command('approve')
  .description('Approve an activity candidate')
  .requiredOption('--id <candidateId>', 'Candidate ID to approve')
  .action((options) => {
    try {
      const result = approveActivityCandidate({ repoRoot, candidateId: options.id });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Approve failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('reject')
  .description('Reject an activity candidate')
  .requiredOption('--id <candidateId>', 'Candidate ID to reject')
  .action((options) => {
    try {
      const result = rejectActivityCandidateById({ repoRoot, candidateId: options.id });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Reject failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('finalize-reflections')
  .description('Process agent decisions through reflection gate')
  .requiredOption('--data <json>', 'JSON string with reflection decisions')
  .action(async (options) => {
    try {
      const { finalizeReflections } = await import('./lib/activity-runner.mjs');
      const result = await finalizeReflections({ repoRoot, decisionsJson: options.data });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Finalize-reflections failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('compact-knowledge')
  .description('Compact system knowledge JSONL files with deterministic logical upsert')
  .action(async () => {
    try {
      const { compactKnowledgeEntries } = await import('./lib/activity-state.mjs');
      const result = compactKnowledgeEntries(repoRoot);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Compact-knowledge failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('auto-compact-knowledge')
  .description('Compact system knowledge JSONL files only when cooldown and garbage thresholds allow it')
  .option('--force', 'Ignore cooldown and threshold gates')
  .action(async (options) => {
    try {
      const { autoCompactKnowledge } = await import('./lib/activity-runner.mjs');
      const result = await autoCompactKnowledge({ repoRoot, force: Boolean(options.force) });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Auto-compact-knowledge failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('revoke')
  .description('Revoke a promoted observation (demote to observed)')
  .requiredOption('--signature <sig>', 'Observation signature to revoke')
  .requiredOption('--date <date>', 'Date of the observation (YYYY-MM-DD)')
  .action(async (options) => {
    try {
      const { revokePromotion } = await import('./lib/activity-runner.mjs');
      const result = revokePromotion({ repoRoot, date: options.date, signature: options.signature });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Revoke failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('delete-observation')
  .description('Delete an observation by signature')
  .requiredOption('--signature <sig>', 'Observation signature to delete')
  .requiredOption('--date <date>', 'Date of the observation (YYYY-MM-DD)')
  .action(async (options) => {
    try {
      const { deleteObservationById } = await import('./lib/activity-runner.mjs');
      const result = deleteObservationById({ repoRoot, date: options.date, signature: options.signature });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Delete-observation failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('digest')
  .description('Show observations for a date')
  .option('--date <date>', 'Date to digest (YYYY-MM-DD, defaults to today in KST)')
  .action(async (options) => {
    try {
      const { getDigestData } = await import('./lib/activity-runner.mjs');
      const { resolveRepoTimezone, todayInTz } = await import('./lib/timezone.mjs');
      const date = options.date ?? todayInTz(resolveRepoTimezone(repoRoot));
      const result = getDigestData({ repoRoot, date });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Digest failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('post-digest')
  .description('Post system activity digest to Slack channel')
  .option('--channel <id>', 'Slack channel ID (default: digest channel from config)')
  .option('--date <date>', 'Date to digest (YYYY-MM-DD, defaults to today in KST)')
  .option('--schedule <label>', 'Schedule label for the digest header (defaults to current KST HH:MM)')
  .action(async (options) => {
    try {
      const { existsSync, mkdirSync } = await import('node:fs');
      const { resolve } = await import('node:path');
      const {
        buildDigestBlocks,
        buildPromotedThreadBlocks,
        buildObservedThreadBlocks,
      } = await import('./lib/activity-digest.mjs');
      const {
        getDigestData,
        loadDigestState,
        saveDigestState,
      } = await import('./lib/activity-runner.mjs');
      const {
        loadExternalActivityRuntimeConfig,
        loadEnvFile,
        loadHermesSlackToken,
      } = await import('../workspace/system/external-activity-runtime/lib/config.mjs');

      for (const envPath of [
        resolve(repoRoot, '.env'),
        resolveSystemWorkspaceDir(repoRoot, 'external-activity-runtime', '.env'),
      ]) {
        if (existsSync(envPath)) loadEnvFile(envPath);
      }
      loadHermesSlackToken();

      if (!process.env.SLACK_BOT_TOKEN) {
        throw new Error('Missing SLACK_BOT_TOKEN');
      }

      const runtimeConfig = loadExternalActivityRuntimeConfig(repoRoot);
      const channel = options.channel ?? runtimeConfig.digest?.channel;
      if (!channel) {
        throw new Error('No digest channel configured. Use --channel <id> or set digest.channel in config.');
      }

      const { resolveRepoTimezone, formatDateInTz, formatTimeInTz } = await import('./lib/timezone.mjs');
      const tz = resolveRepoTimezone(repoRoot, { tz: runtimeConfig.digest?.timezone });
      const date = options.date ?? formatDateInTz(new Date(), tz);
      const schedule = options.schedule ?? formatTimeInTz(new Date(), tz);
      const digest = getDigestData({ repoRoot, date });
      const blocks = buildDigestBlocks({
        promoted: digest.promoted,
        observed: digest.observed,
        schedule,
        maxHeadlineBullets: runtimeConfig.digest?.max_headline_bullets ?? 10,
      });

      const slackHeaders = {
        'Authorization': `Bearer ${process.env.SLACK_BOT_TOKEN}`,
        'Content-Type': 'application/json',
      };
      const postSlackMessage = async (method, payload) => {
        const response = await fetch(`https://slack.com/api/${method}`, {
          method: 'POST',
          headers: slackHeaders,
          body: JSON.stringify(payload),
        });
        const data = await response.json();
        if (!data.ok) {
          throw new Error(`Slack error: ${data.error}`);
        }
        return data;
      };

      const deletePrevious = runtimeConfig.digest?.delete_previous ?? true;
      const previousDigest = deletePrevious
        ? loadDigestState({ repoRoot, channel, date, schedule })
        : null;

      if (previousDigest?.root_ts) {
        const allTs = [previousDigest.root_ts, ...(previousDigest.thread_posts ?? []).map((p) => p.ts)].filter(Boolean);
        for (const ts of allTs.reverse()) {
          await postSlackMessage('chat.delete', { channel, ts });
        }
      }

      const data = await postSlackMessage('chat.postMessage', {
        channel,
        text: `System Activity Digest — ${schedule} KST`,
        blocks,
      });

      const threadPosts = [];
      const promotedBlocks = buildPromotedThreadBlocks({
        items: digest.promoted,
        maxItems: runtimeConfig.digest?.max_items_per_section ?? 10,
      });
      if (promotedBlocks.length > 0) {
        const promotedPost = await postSlackMessage('chat.postMessage', {
          channel,
          thread_ts: data.ts,
          text: `Promoted to team knowledge (${digest.promoted.length})`,
          blocks: promotedBlocks,
        });
        threadPosts.push({ kind: 'promoted', ts: promotedPost.ts, count: digest.promoted.length });
      }

      const observedBlocks = buildObservedThreadBlocks({
        items: digest.observed,
        maxItems: runtimeConfig.digest?.max_items_per_section ?? 10,
      });
      if (observedBlocks.length > 0) {
        const observedPost = await postSlackMessage('chat.postMessage', {
          channel,
          thread_ts: data.ts,
          text: `Observations (${digest.observed.length})`,
          blocks: observedBlocks,
        });
        threadPosts.push({ kind: 'observed', ts: observedPost.ts, count: digest.observed.length });
      }

      mkdirSync(resolve(repoRoot, '.hey', 'external-activity', 'digest-posts'), { recursive: true });
      saveDigestState({
        repoRoot,
        channel,
        date,
        schedule,
        payload: {
          channel,
          date,
          schedule,
          root_ts: data.ts,
          thread_posts: threadPosts,
        },
      });

      console.log(JSON.stringify({
        ok: true,
        channel,
        ts: data.ts,
        date,
        schedule,
        promoted: digest.promoted.length,
        observed: digest.observed.length,
        deleted_previous: Boolean(previousDigest?.root_ts),
        thread_posts: threadPosts,
      }, null, 2));
    } catch (error) {
      console.error(`Post-digest failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('status')
  .description('Show system activity pipeline health and status')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    try {
      const { gatherStatus } = await import('./lib/activity-status.mjs');
      const { loadExternalActivityConfig } = await import('./lib/activity-config.mjs');
      const config = loadExternalActivityConfig(repoRoot);
      const status = gatherStatus(repoRoot, config);

      if (options.json) {
        console.log(JSON.stringify(status, null, 2));
      } else {
        console.log('System Activity Status Report');
        console.log('====================');
        console.log('');
        console.log('Source Health:');
        for (const [src, data] of Object.entries(status.sources)) {
          const icon = data.stale ? '⚠' : '✓';
          const age = data.age_hours !== null ? `${data.age_hours}h ago` : 'no events';
          console.log(`  ${icon} ${src}: ${age} (${data.recent_count} recent)`);
        }
        console.log('');
        const k = status.knowledge;
        console.log(`Knowledge (${status.kst_date.slice(0, 7)}): ${k.total} total | ${k.linked} linked | ${k.indexed} indexed | ${k.revoked} revoked | ${k.rejected} rejected`);
        console.log('');
        const obs = status.observations;
        console.log(`Observations (${obs.date}): ${obs.promoted} promoted | ${obs.observed} observed | ${obs.total} total`);
        console.log('');
        const cfg = status.config;
        console.log(`Config: reflection=${cfg.reflection_enabled ? 'on' : 'off'} (promote≥${cfg.promotion_threshold}, observe≥${cfg.observation_threshold}) | digest=${cfg.digest_enabled ? cfg.digest_schedule.join(',') + ' KST' : 'off'}`);
      }
    } catch (error) {
      console.error(`Status failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('post-status')
  .description('Post system activity status report to Slack channel')
  .option('--channel <id>', 'Slack channel ID (default: digest channel from config)')
  .action(async (options) => {
    try {
      const { gatherStatus, buildStatusBlocks } = await import('./lib/activity-status.mjs');
      const { loadExternalActivityRuntimeConfig, loadEnvFile } = await import('../workspace/system/external-activity-runtime/lib/config.mjs');
      const { existsSync } = await import('node:fs');
      const { resolve } = await import('node:path');

      for (const envPath of [resolve(repoRoot, '.env'), resolveSystemWorkspaceDir(repoRoot, 'external-activity-runtime', '.env')]) {
        if (existsSync(envPath)) loadEnvFile(envPath);
      }

      const runtimeConfig = loadExternalActivityRuntimeConfig(repoRoot);
      const channel = options.channel ?? runtimeConfig.digest?.channel;
      if (!channel) { console.error('No channel configured. Use --channel <id> or set digest.channel in config.'); process.exit(1); }
      if (!process.env.SLACK_BOT_TOKEN) { console.error('Missing SLACK_BOT_TOKEN'); process.exit(1); }

      const status = gatherStatus(repoRoot, runtimeConfig);
      const blocks = buildStatusBlocks(status);

      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${process.env.SLACK_BOT_TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ channel, text: 'System Activity Status Report', blocks }),
      });
      const data = await res.json();
      if (data.ok) {
        console.log(`Status posted to ${channel}`);
      } else {
        console.error(`Slack error: ${data.error}`);
        process.exitCode = 1;
      }
    } catch (error) {
      console.error(`Post status failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

activity
  .command('notify')
  .description('Notify approvers of open candidates (agent-handled — use approval-notify cron)')
  .action(() => {
    console.log('Notify is handled by the approval-notify cron job.');
    console.log('To trigger manually, run: hermes cron run <approval-notify-job-id>');
  });

activity
  .command('push-events')
  .description('Ingest normalized JSON/JSONL events pushed from an AI agent MCP/plugin bridge')
  .option('--file <path>', 'Read events JSON/JSONL from file')
  .option('--stdin', 'Read events JSON/JSONL from stdin')
  .option('--owner <member>', 'Default workspace owner fallback')
  .option('--prepare', 'Immediately run prepare-candidates over pushed events (no git push)')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      let rawInput = '';
      if (options.file) {
        rawInput = readFileSync(resolve(repoRoot, options.file), 'utf8');
      } else if (options.stdin || !input.isTTY) {
        rawInput = readFileSync(0, 'utf8');
      } else {
        throw new Error('Pass --file <path> or pipe JSON/JSONL via --stdin');
      }
      const { pushAgentActivityEvents } = await import('./lib/activity-runner.mjs');
      const result = await pushAgentActivityEvents({
        repoRoot,
        rawInput,
        defaultWorkspaceOwner: options.owner || process.env.MEMBER || 'lead',
        prepare: Boolean(options.prepare),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`push-events failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

// ── Agent-agnostic desk setup, connectors, and agent-managed cron ─────────────

const setupCmd = program.command('setup').description('Inspect and apply deterministic desk onboarding (init/join)');

setupCmd
  .command('status')
  .description('Inspect runtime tools, .env identity, starter state, capabilities, and sibling repos')
  .option('--no-scan', 'Skip scanning parent directory for sibling git repos')
  .option('--skip-remote', 'Skip git fetch check for tooling-current capability')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { inspectSetupStatus } = await import('./lib/desk-setup.mjs');
    const status = inspectSetupStatus(repoRoot, {
      scanParent: options.scan !== false,
      skipRemoteCheck: Boolean(options.skipRemote),
    });
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    console.log(`Desk setup status (${status.repo_root})`);
    console.log(`  needs_bootstrap: ${status.needs_bootstrap} | recommended mode: ${status.mode_recommendation}`);
    console.log(`  member: ${status.env.member || '(unset)'} | language: ${status.env.language || '(unset)'} | tone: ${status.env.tone || '(unset)'} | tz: ${status.env.timezone || status.detected_timezone || 'UTC'}`);
    console.log(`  node: ${status.tools.node.version} (${status.tools.node.ok ? 'ok' : 'upgrade needed'}) | pnpm: ${status.tools.pnpm.installed ? status.tools.pnpm.version : 'missing'} | gh: ${status.tools.gh.installed ? (status.tools.gh.authenticated ? 'authed' : 'unauthed') : 'missing'}`);
    console.log(`  sibling git repos: ${status.sibling_git_repos.map((r) => r.name).join(', ') || '(none)'}`);
  });

setupCmd
  .command('apply')
  .description('Apply non-interactive desk setup (preserving unrelated .env secrets)')
  .requiredOption('--member <id>', 'Member identifier (lowercase)')
  .option('--mode <mode>', 'Setup mode: init | join (auto-detected if omitted)')
  .option('--role <role>', 'Member role label for content/vocab/members.yml')
  .option('--lang <code>', 'Preferred response language (en, ko, ja, zh, ...)', 'en')
  .option('--tone <tone>', 'Interaction tone (concise|terse, balanced, coaching|warm)', 'balanced')
  .option('--tz <iana>', 'IANA timezone (e.g. America/New_York, Europe/London, Asia/Seoul)')
  .option('--areas <csv>', 'Comma-separated domain areas (init mode)')
  .option('--teammates <csv>', 'Optional comma-separated teammate id[:role] pairs to scaffold')
  .option('--git-name <name>', 'Git commit author name (auto-set locally if unset)')
  .option('--git-email <email>', 'Git commit author email (auto-set locally if unset)')
  .option('--prune-starters', 'Remove untouched starter fixtures (lead/member) in init mode')
  .option('--sync-repos-vocab', 'Sync content/vocab/repos.yml with repo name, siblings, and prune placeholders')
  .option('--no-sync-repos-vocab', 'Skip syncing content/vocab/repos.yml')
  .option('--no-repos-scan', 'Skip auto-generating workspace/<member>/repos.yml')
  .option('--origin <url>', 'Re-home origin remote to team repo URL (moving hey-mgmt template to push-disabled upstream)')
  .option('--local-only', 'Re-home hey-mgmt template to push-disabled upstream and remove origin')
  .option('--no-env', 'Skip updating .env during apply')
  .option('--no-upgrade', 'Skip building index/catalog/kg during apply')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { applySetup } = await import('./lib/desk-setup.mjs');
      const result = applySetup(repoRoot, {
        mode: options.mode,
        member: options.member,
        role: options.role,
        lang: options.lang,
        tone: options.tone,
        tz: options.tz,
        areas: options.areas,
        teammates: options.teammates,
        gitName: options.gitName,
        gitEmail: options.gitEmail,
        pruneStarters: Boolean(options.pruneStarters),
        syncReposVocab: options.syncReposVocab,
        origin: options.origin,
        localOnly: Boolean(options.localOnly),
        scanSiblings: options.reposScan !== false,
        updateEnv: options.env !== false,
        runUpgrade: options.upgrade !== false,
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`Setup applied (${result.mode}) for member '${result.member}' (${result.language}/${result.tone})`);
        console.log(`  workspace: ${result.workspace_dir}`);
        console.log(`  validation: ${result.validation.errors} error(s), ${result.validation.warnings} warning(s)`);
      }
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      console.error(`Setup apply failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

setupCmd
  .command('rehome')
  .description('Rename hey-mgmt template origin to push-disabled upstream and bind team origin (or local-only)')
  .option('--origin <url>', 'Team repository Git URL to set as origin')
  .option('--local-only', 'Keep local-only without an origin remote')
  .option('--create-gh <repo>', 'Create a new GitHub repo (e.g. my-org/team-mgmt) via gh CLI and bind as origin')
  .option('--visibility <vis>', 'GitHub repo visibility for --create-gh: private | public', 'private')
  .option('--allow-public', 'Explicitly allow creating a public GitHub repository (private is enforced by default)')
  .option('--upstream-name <name>', 'Remote name for the read-only hey-mgmt template', 'upstream')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { rehomeGitRemotes } = await import('./lib/desk-setup.mjs');
      const result = rehomeGitRemotes(repoRoot, {
        origin: options.origin,
        localOnly: Boolean(options.localOnly),
        createGh: options.createGh,
        visibility: options.visibility,
        allowPublic: Boolean(options.allowPublic),
        upstreamName: options.upstreamName,
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Git remotes re-homed (${result.mode})`);
      console.log(`  origin: ${result.remotes.origin_url || '(none / local-only)'}`);
      console.log(`  ${result.upstream_name}: ${result.remotes.upstream_url || '(none)'} (push=${result.remotes.upstream_push_url || 'n/a'})`);
    } catch (error) {
      console.error(`Setup rehome failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

setupCmd
  .command('wizard')
  .description('Stateful 5-stage setup wizard spec, progress tracker, and detected defaults')
  .option('--no-scan', 'Skip scanning parent directory for sibling git repos')
  .option('--complete-stage <n>', 'Mark stage 1..5 as completed in .hey/setup-state.json', collect, [])
  .option('--skip-stage <n>', 'Mark optional stage 3 or 4 as skipped in .hey/setup-state.json', collect, [])
  .option('--reset-state', 'Reset .hey/setup-state.json before inspecting wizard state')
  .option('--next-only', 'Only include state.next_stage in stages array')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { buildSetupWizardSpec, updateWizardState } = await import('./lib/desk-setup.mjs');
      if (options.resetState) {
        updateWizardState(repoRoot, { reset: true });
      }
      if ((options.completeStage && options.completeStage.length > 0) || (options.skipStage && options.skipStage.length > 0)) {
        updateWizardState(repoRoot, {
          completeStages: options.completeStage ?? [],
          skipStages: options.skipStage ?? [],
        });
      }
      const spec = buildSetupWizardSpec(repoRoot, {
        scanParent: options.scan !== false,
        skipRemoteCheck: true,
        nextOnly: Boolean(options.nextOnly),
      });
      if (options.json) {
        console.log(JSON.stringify(spec, null, 2));
        return;
      }
      console.log(`hey-mgmt 5-Stage Setup Wizard (mode=${spec.entry_mode}, day2_mode=${spec.state.day2_mode}, next=${spec.state.next_stage_number ?? 'done'})`);
      const completed = new Set(spec.state.completed_stages);
      const skipped = new Set(spec.state.skipped_stages);
      for (const st of spec.stages) {
        const mark = completed.has(st.stage) ? '✓' : skipped.has(st.stage) ? '↷' : st.stage === spec.state.next_stage_number ? '→' : '○';
        console.log(`  [${mark}] [Stage ${st.stage}/5] ${st.title}`);
      }
    } catch (error) {
      console.error(`Setup wizard failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

setupCmd
  .command('global-link')
  .description('Inspect, apply, or remove global AI agent pointers (~/.claude, ~/.codex, ~/.gemini, ~/.agents) so non-repo users can chat from any folder')
  .option('--status', 'Inspect global agent pointer status (default)')
  .option('--apply', 'Add or update global agent pointer block for this desk')
  .option('--remove', 'Remove global agent pointer block cleanly')
  .option('--targets <csv>', 'Comma-separated targets: claude,codex,gemini,agents,all (auto-detected if omitted)')
  .option('--home-dir <path>', 'Override home directory (for testing/sandboxes)')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { configureGlobalAgentLinks, inspectGlobalAgentLinks } = await import('./lib/desk-setup.mjs');
      if (options.apply && options.remove) {
        throw new Error('Specify either --apply or --remove, not both.');
      }
      const result = (options.apply || options.remove)
        ? configureGlobalAgentLinks(repoRoot, {
            homeDir: options.homeDir,
            targets: options.targets,
            remove: Boolean(options.remove),
          })
        : {
            ok: true,
            action: 'status',
            repo_root: repoRoot,
            status: inspectGlobalAgentLinks(repoRoot, { homeDir: options.homeDir }),
          };
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Global desk link (${result.action}) for ${result.repo_root}`);
      for (const item of result.status) {
        console.log(`  ${item.target}: ${item.linked ? (item.linked_to_this_desk ? 'linked (this desk)' : 'linked (other desk)') : 'unlinked'} (${item.file})`);
      }
    } catch (error) {
      console.error(`Global link failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

setupCmd
  .command('github-auth')
  .description('Inspect or complete low-friction GitHub login, git credential/author sync, and pending org/repo invite acceptance')
  .option('--status', 'Inspect GitHub CLI/GCM status, Git identity, pending invites, and repo access (default)')
  .option('--login', 'Run browser sign-in with automatic 8-digit code clipboard copy')
  .option('--force-login', 'Re-run browser sign-in even if already authenticated')
  .option('--complete', 'Run login (if needed), wire gh auth setup-git, fill git user.name/email, and accept pending org/repo invites')
  .option('--sync-git', 'Wire gh auth setup-git and fill missing git user.name/email')
  .option('--no-sync-git', 'Skip git credential/author setup during --complete')
  .option('--overwrite-git-identity', 'Overwrite existing git user.name/email with GitHub profile values')
  .option('--accept-invites', 'Accept pending GitHub organization and repository collaborator invitations')
  .option('--no-accept-invites', 'Skip pending invitation acceptance during --complete')
  .option('--no-clipboard', 'Do not pass --clipboard to gh auth login --web')
  .option('--org <org>', 'Target GitHub organization login')
  .option('--repo <repoOrUrl>', 'Target GitHub repository URL or owner/repo')
  .option('--scopes <csv>', 'OAuth scopes for gh auth login --web', 'write:org,user:email')
  .option('--json', 'Output JSON')
  .action(async (options, command) => {
    try {
      const { completeGithubOnboarding, inspectGithubOnboarding } = await import('./lib/desk-setup.mjs');
      const syncGitExplicit = command.getOptionValueSource('syncGit') === 'cli';
      const acceptInvitesExplicit = command.getOptionValueSource('acceptInvites') === 'cli';
      const runActions =
        !options.status &&
        (Boolean(options.complete) ||
          Boolean(options.login) ||
          Boolean(options.forceLogin) ||
          (syncGitExplicit && options.syncGit !== false) ||
          (acceptInvitesExplicit && options.acceptInvites !== false));

      if (!runActions) {
        const status = inspectGithubOnboarding(repoRoot, {
          org: options.org,
          repo: options.repo,
        });
        if (options.json) {
          console.log(JSON.stringify(status, null, 2));
          return;
        }
        console.log(`GitHub auth status (${status.gh.authenticated ? `authenticated as ${status.user?.login || 'unknown'}` : 'not authenticated'})`);
        console.log(`  git author (${status.git_identity.scope}): ${status.git_identity.user_name || '(unset)'} <${status.git_identity.user_email || '(unset)'}>`);
        console.log(`  pending invites: org=${status.pending_org_invites.length}, repo=${status.pending_repo_invites.length}`);
        if (status.repo_access) {
          console.log(`  repo access (${status.repo_access.full_name}): ${status.repo_access.accessible ? 'accessible' : `blocked (${status.repo_access.reason})`}`);
        }
        return;
      }

      const completeAll = Boolean(options.complete);
      const result = completeGithubOnboarding(repoRoot, {
        login: completeAll || Boolean(options.login) || Boolean(options.forceLogin),
        forceLogin: Boolean(options.forceLogin),
        syncGit: completeAll ? options.syncGit !== false : (syncGitExplicit && options.syncGit !== false),
        overwriteGitIdentity: Boolean(options.overwriteGitIdentity),
        acceptInvites: completeAll ? options.acceptInvites !== false : (acceptInvitesExplicit && options.acceptInvites !== false),
        org: options.org,
        repo: options.repo,
        scopes: options.scopes,
        clipboard: options.clipboard !== false,
      });

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`GitHub onboarding (${result.ok ? 'ready' : 'action needed'})`);
      if (result.accepted_org_invites.length > 0) {
        console.log(`  accepted org invites: ${result.accepted_org_invites.join(', ')}`);
      }
      if (result.accepted_repo_invites.length > 0) {
        console.log(`  accepted repo invites: ${result.accepted_repo_invites.join(', ')}`);
      }
      for (const step of result.next_steps) {
        console.log(`  next (${step.kind}): ${step.message}${step.url ? ` (${step.url})` : ''}`);
      }
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      console.error(`GitHub auth failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

const connectorCmd = program.command('connector').description('Inspect, discover, configure, and test external ingestion connectors');

connectorCmd
  .command('status')
  .description('Show status, mode, credential readiness, and watermarks for all connectors')
  .option('--stale-minutes <n>', 'Age threshold in minutes to flag stale enabled connectors', '120')
  .option('--json', 'Output raw JSON')
  .action(async (options) => {
    const { inspectConnectorsStatus } = await import('./lib/desk-connectors.mjs');
    const status = inspectConnectorsStatus(repoRoot, { maxAgeMinutes: Number(options.staleMinutes) });
    if (options.json) {
      console.log(JSON.stringify(status, null, 2));
      return;
    }
    for (const c of status.connectors) {
      const state = c.enabled ? `on (${c.mode})` : 'off';
      const cred = c.credentials_ready ? 'creds:ready' : `creds:missing(${c.missing_env_keys.join(',')})`;
      const stale = c.enabled ? (c.stale ? `stale:${c.stale_reason}` : 'fresh') : '-';
      console.log(`  ${c.source.padEnd(11)} ${state.padEnd(18)} ${cred.padEnd(36)} ${stale}`);
    }
  });

connectorCmd
  .command('manifest <source>')
  .description('Print onboarding manifest / setup instructions (e.g. slack)')
  .option('--bot-name <name>', 'Bot display name for Slack manifest', 'hey-desk')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    if (String(source).toLowerCase() !== 'slack') {
      console.error(`Manifest generation is currently supported for 'slack' (got '${source}').`);
      process.exitCode = 1;
      return;
    }
    const { renderSlackAppManifest } = await import('./lib/desk-connectors.mjs');
    const payload = renderSlackAppManifest({ botName: options.botName });
    console.log(JSON.stringify(payload, null, 2));
  });

connectorCmd
  .command('discover <source>')
  .description('Discover channels, repos, Drive folders, or Notion databases using configured credentials')
  .option('--org <org>', 'GitHub organization filter')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    try {
      const { discoverConnectorTargets } = await import('./lib/desk-connectors.mjs');
      const result = await discoverConnectorTargets(repoRoot, source, { org: options.org });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Discover failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

connectorCmd
  .command('configure <source>')
  .description('Atomically configure connector policy, runtime config, and .env keys')
  .option('--mode <mode>', 'Ingestion mode: api-token | agent-mcp', 'api-token')
  .option('--enable', 'Enable connector (default)')
  .option('--disable', 'Disable connector')
  .option('--channels <csv>', 'Comma-separated Slack channel IDs')
  .option('--repos <csv>', 'Comma-separated GitHub owner/repo targets')
  .option('--folders <csv>', 'Comma-separated Google Drive folder URLs or IDs')
  .option('--shared-drives <csv>', 'Comma-separated Google Shared Drive IDs')
  .option('--spaces <csv>', 'Comma-separated Confluence space keys')
  .option('--databases <csv>', 'Comma-separated Notion database IDs')
  .option('--query <query>', 'Gmail search query override')
  .option('--set-env <kv...>', 'Set .env KEY=VALUE entries without touching unrelated secrets', collect, [])
  .option('--prepare-env', 'Scaffold empty .env key slots for out-of-band secret entry without passing tokens in chat')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    try {
      const { configureConnector } = await import('./lib/desk-connectors.mjs');
      const enabled = options.disable ? false : true;
      const result = configureConnector(repoRoot, source, {
        mode: options.mode,
        enabled,
        channels: options.channels,
        repos: options.repos,
        folders: options.folders,
        sharedDrives: options.sharedDrives,
        spaces: options.spaces,
        databases: options.databases,
        query: options.query,
        envUpdates: options.setEnv,
        prepareEnv: Boolean(options.prepareEnv),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Configure failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

connectorCmd
  .command('test <source>')
  .description('Run a fast read-only smoke test against a configured connector')
  .option('--json', 'Output JSON')
  .action(async (source) => {
    try {
      const { testConnector } = await import('./lib/desk-connectors.mjs');
      const result = await testConnector(repoRoot, source);
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Connector test failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

connectorCmd
  .command('oauth-url <source>')
  .description('Generate an OAuth authorization URL (currently supported for gmail)')
  .option('--redirect-uri <uri>', 'OAuth redirect URI', 'http://localhost')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    try {
      if (String(source).toLowerCase() !== 'gmail') {
        throw new Error(`OAuth URL generation is currently supported for 'gmail' (got '${source}').`);
      }
      const { renderGmailOAuthUrl } = await import('./lib/desk-connectors.mjs');
      const result = await renderGmailOAuthUrl(repoRoot, { redirectUri: options.redirectUri });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Open this URL to authorize Gmail (redirect_uri=${result.redirect_uri}):\n${result.auth_url}`);
    } catch (error) {
      console.error(`OAuth URL failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

connectorCmd
  .command('oauth-exchange <source>')
  .description('Exchange an OAuth authorization code for a refresh token and save to .env')
  .requiredOption('--code <code>', 'Authorization code from OAuth redirect')
  .option('--redirect-uri <uri>', 'OAuth redirect URI', 'http://localhost')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    try {
      if (String(source).toLowerCase() !== 'gmail') {
        throw new Error(`OAuth code exchange is currently supported for 'gmail' (got '${source}').`);
      }
      const { exchangeGmailOAuthCode } = await import('./lib/desk-connectors.mjs');
      const result = await exchangeGmailOAuthCode(repoRoot, {
        code: options.code,
        redirectUri: options.redirectUri,
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
        return;
      }
      console.log(`Saved ${result.env_updated_keys.join(', ')} to .env for Gmail.`);
    } catch (error) {
      console.error(`OAuth exchange failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

connectorCmd
  .command('secret <source>')
  .description('Enter connector or custom credentials out-of-band via ephemeral local web UI (--web) or terminal')
  .option('--web', 'Launch an ephemeral 127.0.0.1 web form with guided questions and optional live verification')
  .option('--spawn', 'Run --web in a detached self-closing background worker and return the local URL immediately')
  .option('--wait', 'Block until the user submits, cancels, or times out in --web mode')
  .option('--no-open', 'Do not auto-open the browser in --web mode (still prints/returns the local URL)')
  .option('--timeout <seconds>', 'Ephemeral web form lifetime in seconds', '600')
  .option('--lang <code>', 'Initial UI language for --web (ko | en)')
  .option('--key <ENV_KEY>', 'Target .env key(s) when <source> is custom', collect, [])
  .option('--title <text>', 'Custom web form title when <source> is custom')
  .option('--question <text>', 'Custom question prompt explaining what the secret is for when <source> is custom')
  .option('--hint <text>', 'Custom issuance/format hint when <source> is custom')
  .option('--doc-url <url>', 'Optional reference link button when <source> is custom')
  .option('--check', 'Non-interactive: scaffold empty .env key slots and report boolean readiness only')
  .option('--all-keys', 'Prompt for all credential keys in TTY mode, even if already set')
  .option('--json', 'Output JSON')
  .action(async (source, options) => {
    try {
      const { getConnectorPromptKeys, prepareConnectorSecretSlots } = await import('./lib/desk-connectors.mjs');
      const { parseEnvFile, upsertEnvVariables } = await import('./lib/desk-setup.mjs');

      if (options.web) {
        const { spawnDetachedSecretServer, startEphemeralSecretServer } = await import('./lib/desk-secret-ui.mjs');
        const uiOpts = {
          source,
          timeoutSeconds: Number(options.timeout),
          openBrowser: options.open !== false,
          lang: options.lang,
          customKeys: options.key,
          title: options.title,
          question: options.question,
          hint: options.hint,
          docUrl: options.docUrl,
        };
        const useSpawn = options.wait ? false : (Boolean(options.spawn) || Boolean(options.json) || !input.isTTY);
        if (useSpawn) {
          const started = await spawnDetachedSecretServer(repoRoot, uiOpts);
          if (options.json) {
            console.log(JSON.stringify(started, null, 2));
          } else {
            console.log(`Local secret form ready (${started.source}): ${started.url}`);
            console.log(`  browser_opened: ${started.browser_opened} | expires_at: ${started.expires_at}`);
            console.log(`  verify readiness afterward: ${started.check_command}`);
          }
          return;
        }

        const srv = await startEphemeralSecretServer(repoRoot, uiOpts);
        console.error(`Opened local secret form (${srv.source}): ${srv.url}`);
        console.error(`Waiting for submission in browser (expires ${srv.expires_at})...`);
        const outcome = await srv.waitForCompletion;
        if (options.json) {
          console.log(JSON.stringify(outcome, null, 2));
        } else if (outcome.ok) {
          console.log(`Saved ${outcome.saved_keys.join(', ') || '(unchanged)'} to .env (credentials_ready=${outcome.credentials_ready}).`);
          if (outcome.verification_detail) console.log(`  verified: ${outcome.verification_detail}`);
        } else {
          console.log(`Secret form closed without saving (status=${outcome.status}).`);
        }
        if (!outcome.ok) process.exitCode = 1;
        return;
      }

      if (String(source).trim().toLowerCase() === 'custom') {
        const keys = (options.key ?? []).map((k) => String(k).trim()).filter(Boolean);
        if (keys.length === 0) {
          throw new Error("Source 'custom' requires --key <ENV_KEY> (or use --web).");
        }
        const envPath = resolve(repoRoot, '.env');
        const env = parseEnvFile(envPath);
        const missing = keys.filter((k) => !env[k]);
        const payload = {
          ok: true,
          source: 'custom',
          env_path: envPath,
          credentials_ready: missing.length === 0,
          present_env_keys: keys.filter((k) => Boolean(env[k])),
          missing_env_keys: missing,
          web_command: `./hey connector secret custom ${keys.map((k) => `--key ${k}`).join(' ')} --web`,
        };
        if (options.json) {
          console.log(JSON.stringify(payload, null, 2));
        } else {
          console.log(`Custom secret keys credentials_ready=${payload.credentials_ready} (missing: ${missing.join(', ') || 'none'})`);
        }
        return;
      }

      const checkResult = prepareConnectorSecretSlots(repoRoot, source);

      if (options.check || options.json || !input.isTTY) {
        if (options.json) {
          console.log(JSON.stringify(checkResult, null, 2));
          return;
        }
        console.log(`Connector '${checkResult.source}' credentials_ready=${checkResult.credentials_ready}`);
        if (checkResult.scaffolded_empty_keys.length > 0) {
          console.log(`  scaffolded empty .env keys: ${checkResult.scaffolded_empty_keys.join(', ')}`);
        }
        if (checkResult.missing_env_keys.length > 0) {
          console.log(`  missing: ${checkResult.missing_env_keys.join(', ')}`);
          console.log(`  run '${checkResult.web_command}' (browser) or '${checkResult.tty_command}' (terminal)`);
        }
        return;
      }

      const specs = getConnectorPromptKeys(checkResult.source);
      const missingSet = new Set(checkResult.missing_env_keys);
      const toPrompt = options.allKeys
        ? specs
        : specs.filter((s) => !checkResult.present_env_keys.includes(s.key) || missingSet.has(s.key));

      if (toPrompt.length === 0) {
        console.log(`All credential keys for '${checkResult.source}' are already present (credentials_ready=${checkResult.credentials_ready}). Pass --all-keys to overwrite.`);
        return;
      }

      const { Writable } = await import('node:stream');
      const updates = {};
      for (const spec of toPrompt) {
        let muted = false;
        const maskedOut = new Writable({
          write(chunk, encoding, callback) {
            if (!muted) output.write(chunk, encoding);
            callback();
          },
        });
        const rl = readline.createInterface({ input, output: maskedOut, terminal: true });
        try {
          const promptText = `${spec.label} [${spec.key}] (leave blank to skip): `;
          const answerPromise = rl.question(promptText);
          if (spec.secret) muted = true;
          const answer = (await answerPromise).trim();
          if (spec.secret) output.write('\n');
          if (answer) updates[spec.key] = answer;
        } finally {
          rl.close();
        }
      }

      if (Object.keys(updates).length > 0) {
        const saved = upsertEnvVariables(resolve(repoRoot, '.env'), updates);
        console.log(`Saved ${saved.updated_keys.join(', ')} to .env (values hidden).`);
      } else {
        console.log('No values entered; .env left unchanged.');
      }
      const after = prepareConnectorSecretSlots(repoRoot, checkResult.source);
      console.log(`Connector '${after.source}' credentials_ready=${after.credentials_ready}`);
    } catch (error) {
      console.error(`Connector secret failed for ${source}: ${error.message}`);
      process.exitCode = 1;
    }
  });

const cronCmd = program.command('cron').description('Agent-managed cron definitions, prompt rendering, and execution guards');

cronCmd
  .command('list')
  .description('List standard agent-managed desk cron jobs')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    const { listCronJobs } = await import('./lib/desk-cron.mjs');
    const jobs = listCronJobs();
    if (options.json) {
      console.log(JSON.stringify(jobs, null, 2));
      return;
    }
    for (const j of jobs) {
      console.log(`  ${j.id.padEnd(22)} ${j.default_cron.padEnd(18)} ${j.title}`);
    }
  });

cronCmd
  .command('render')
  .description('Render stateless schedule + prompt for your AI agent scheduler (no OS launchd/crontab)')
  .option('--job <id>', 'Job id (activity-sync | desk-morning-prep | desk-midday-compass | desk-evening-scaffold | all)', 'all')
  .option('--member <member>', 'Member override')
  .option('--tz <iana>', 'IANA timezone (e.g. Asia/Seoul)')
  .option('--schedule <cron>', '5-field cron schedule override (single job)')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { listCronJobs, renderCronJob } = await import('./lib/desk-cron.mjs');
      const ids = options.job === 'all' ? listCronJobs().map((j) => j.id) : [options.job];
      const rendered = ids.map((job) =>
        renderCronJob(repoRoot, {
          job,
          member: options.member,
          tz: options.tz,
          schedule: ids.length === 1 ? options.schedule : undefined,
        }),
      );
      const outputPayload = ids.length === 1 ? rendered[0] : rendered;
      if (options.json) {
        console.log(JSON.stringify(outputPayload, null, 2));
        return;
      }
      for (const r of rendered) {
        console.log(`=== ${r.job} (${r.cron_with_tz}) ===`);
        console.log(`cwd: ${r.cwd}\n`);
        console.log(r.prompt);
        console.log('');
      }
    } catch (error) {
      console.error(`Cron render failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

cronCmd
  .command('preflight')
  .description('Check lock & cooldown before running an agent-managed cron turn')
  .requiredOption('--job <id>', 'Job id')
  .option('--cooldown-minutes <n>', 'Cooldown window in minutes')
  .option('--pull', 'Best-effort git pull --rebase --autostash before checking')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { preflightCronJob } = await import('./lib/desk-cron.mjs');
      const result = preflightCronJob(repoRoot, {
        job: options.job,
        cooldownMinutes: options.cooldownMinutes !== undefined ? Number(options.cooldownMinutes) : undefined,
        pull: Boolean(options.pull),
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Cron preflight failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

cronCmd
  .command('complete')
  .description('Release lock and record completion timestamp for an agent-managed cron turn')
  .requiredOption('--job <id>', 'Job id')
  .option('--status <status>', 'Completion status (ok | error | skipped)', 'ok')
  .option('--summary <text>', 'Short run summary', '')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { completeCronJob } = await import('./lib/desk-cron.mjs');
      const result = completeCronJob(repoRoot, {
        job: options.job,
        status: options.status,
        summary: options.summary,
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (error) {
      console.error(`Cron complete failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

const collectPlanArg = (val, prev = []) => [...prev, val];

program
  .command('where')
  .description('Show one-line turn summary + daily log snap, manage ## Plan anchors, or inspect bounded-breadth focus MAP/PATH')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--now <iso>', 'Override current timestamp (ISO 8601) for deterministic testing')
  .option('--both-planes', 'Return both work and inbox planes (JSON)')
  .option('--tree', 'Render concise, human-readable Markdown bullet-point focus summary for explicit Where-Am-I inspection')
  .option('--current <label>', 'Short active work label for this turn in --tree output')
  .option('--task <taskId>', 'Active task ID for timeline/anchor alignment tracking')
  .option('--cause <text>', 'Cause & purpose for one-line turn summary and daily log snap')
  .option('--result <text>', 'Result & effect for one-line turn summary and daily log snap')
  .option('--summary <text>', 'Pre-formatted one-line turn summary (alternative to --cause / --result)')
  .option('--off-spine', 'Mark --current as an off-spine side thread in --tree output')
  .option('--off-plan', 'Explicitly mark this turn as outside today/weekly plan anchors')
  .option('--plan-add <item>', 'Append a `- [ ]` anchor item (task ID or text) to today\'s ## Plan (repeatable)', collectPlanArg, [])
  .option('--plan-replace <item>', 'Replace open `- [ ]` items in today\'s ## Plan while keeping `- [x]` items (repeatable)', collectPlanArg, [])
  .option('--plan-done <match>', 'Check off matching `- [ ]` item in today\'s ## Plan as `- [x]` (repeatable)', collectPlanArg, [])
  .option('--snooze-compass', 'Snooze timeline compass reminders for the rest of today')
  .option('--no-compass', 'Skip timeline compass evaluation on this call')
  .option('--lang <lang>', 'Language for summary/--tree output: ko | en (defaults to $LANGUAGE or en)')
  .option('--snap', 'Record one-line summary or conversation location under ## Log in workspace/<member>/logs/YYYY-MM-DD.md')
  .option('--no-snap', 'Skip automatic daily log snap when summary flags or --tree --current are used')
  .option('--repo <name>', 'Optional repository name to record in the daily log snap entry')
  .option('--session <ref>', 'Optional conversation/session ref to record in the daily log snap entry')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');

      const {
        appendWhereAmISnapLog,
        buildFocusSwitchPrompt,
        countRecentOffSpineSnaps,
        formatTurnSummaryBlock,
        formatTurnSummaryLine,
        formatWhereAmITree,
      } = await import('./lib/focus-locus.mjs');
      const { evaluateTurnCompass, mutateDailyPlan } = await import('./lib/timeline-compass.mjs');

      const lang = options.lang ?? process.env.LANGUAGE ?? 'en';
      const hasSummary = Boolean(options.summary || options.cause || options.result);
      const planAdd = options.planAdd ?? [];
      const planReplace = options.planReplace ?? [];
      const planDone = options.planDone ?? [];
      const hasPlanMutation = planAdd.length > 0 || planReplace.length > 0 || planDone.length > 0;

      if ((hasSummary || hasPlanMutation || options.snoozeCompass) && !options.tree && !options.bothPlanes) {
        let planMutation = null;
        if (hasPlanMutation) {
          if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
          planMutation = mutateDailyPlan(repoRoot, {
            member,
            today: options.today ?? null,
            add: planAdd,
            replace: planReplace,
            done: planDone,
          });
        }

        const shouldSnap = hasSummary && options.snap !== false;
        const snapResult = shouldSnap
          ? appendWhereAmISnapLog(repoRoot, null, {
              member,
              summary: options.summary ?? null,
              cause: options.cause ?? null,
              result: options.result ?? null,
              lang,
              repo: options.repo ?? null,
              session: options.session ?? null,
              today: options.today ?? null,
              now: options.now ?? null,
            })
          : null;

        let compass = null;
        if (options.compass !== false && (shouldSnap || hasPlanMutation || options.snoozeCompass)) {
          if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
          compass = evaluateTurnCompass(repoRoot, {
            member,
            today: options.today ?? null,
            now: options.now ?? null,
            lang,
            task: options.task ?? null,
            cause: options.cause ?? null,
            result: options.result ?? null,
            summary: options.summary ?? null,
            offPlan: Boolean(options.offPlan || options.offSpine),
            snooze: Boolean(options.snoozeCompass),
            planJustCompleted: Boolean(planMutation?.changed && planDone.length > 0),
            planJustUpdated: Boolean(planMutation?.changed && (planAdd.length > 0 || planReplace.length > 0)),
          });
        }

        const summaryLine = formatTurnSummaryLine({
          summary: options.summary ?? null,
          cause: options.cause ?? null,
          result: options.result ?? null,
          lang,
        });
        const formatted = formatTurnSummaryBlock({
          summary: options.summary ?? null,
          cause: options.cause ?? null,
          result: options.result ?? null,
          lang,
        });
        if (options.json) {
          console.log(
            JSON.stringify(
              {
                member,
                lang,
                summary: summaryLine,
                formatted,
                snap: snapResult,
                ...(planMutation ? { plan: planMutation } : {}),
                ...(compass ? { compass } : {}),
              },
              null,
              2
            )
          );
        } else {
          const outLines = [compass?.compass_line, formatted].filter(Boolean);
          console.log(outLines.join('\n\n'));
        }
        return;
      }

      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);

      if (options.bothPlanes) {
        const both = buildBothPlanesFocusView(repoRoot, {
          member,
          breadth: options.breadth ?? null,
          today: options.today ?? null,
        });
        console.log(JSON.stringify(both, null, 2));
        return;
      }

      const view = buildWhereAmI(repoRoot, {
        member,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
        today: options.today ?? null,
      });
      const shouldSnap = options.snap === true || (options.snap !== false && Boolean(hasSummary || (options.tree && options.current)));
      if (shouldSnap) {
        appendWhereAmISnapLog(repoRoot, view, {
          member,
          current: options.current ?? null,
          summary: options.summary ?? null,
          cause: options.cause ?? null,
          result: options.result ?? null,
          offSpine: Boolean(options.offSpine),
          lang,
          repo: options.repo ?? null,
          session: options.session ?? null,
          today: options.today ?? null,
        });
      }
      const snapStats = countRecentOffSpineSnaps(repoRoot, member, {
        today: view.today,
        includeCurrentOffSpine: !shouldSnap && Boolean(options.offSpine),
      });
      const switchPrompt = buildFocusSwitchPrompt(view, {
        offSpine: Boolean(options.offSpine),
        offSpineStreak: snapStats.streak,
        lang,
      });
      const jsonView = options.json
        ? {
            ...view,
            off_spine_streak: snapStats.streak,
            ...(switchPrompt ? { switch_prompt: switchPrompt } : {}),
          }
        : null;
      const output = options.json
        ? JSON.stringify(jsonView, null, 2)
        : options.tree
          ? formatWhereAmITree(view, {
              current: options.current ?? null,
              offSpine: Boolean(options.offSpine),
              lang,
              offSpineStreak: snapStats.streak,
              switchPrompt,
            })
          : formatWhereAmI(view, {
              offSpine: Boolean(options.offSpine),
              offSpineStreak: snapStats.streak,
            });
      console.log(output);
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

const focusCmd = program.command('focus').description('Bounded-breadth DFS navigation and non-destructive fold commands');

focusCmd
  .command('status')
  .description('Alias for ./hey where')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--today <date>', 'Override today (YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const view = buildWhereAmI(repoRoot, {
        member,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
        today: options.today ?? null,
      });
      console.log(options.json ? JSON.stringify(view, null, 2) : formatWhereAmI(view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('dive [target]')
  .description('Dive one level deeper into a slot number (1..B) or artifact/fold ID')
  .option('--target <id>', 'Slot number or ID (alternative to positional)')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--hint <text>', 'Optional resume hint left on parent frame')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((targetArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const target = options.target ?? targetArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!target) throw new Error('target slot or ID is required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusDive(repoRoot, {
        member,
        target,
        plane: options.plane ?? null,
        hint: options.hint ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('ascend')
  .description('Pop back up one DFS level (or unwind with --to <depth|nodeId|root> / --root)')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--hint <text>', 'Optional resume hint saved on popped frame')
  .option('--to <target>', 'Unwind to depth number, node ID, or "root"')
  .option('--root', 'Unwind all the way to root (depth 0)')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusAscend(repoRoot, {
        member,
        plane: options.plane ?? null,
        hint: options.hint ?? null,
        to: options.to ?? null,
        root: Boolean(options.root),
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('swap [slot] [target]')
  .description('Swap a Folded Shelf candidate into an active slot (1..B)')
  .option('--slot <n>', 'Slot number (1..B)')
  .option('--target <id>', 'Target ID')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((slotArg, targetArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const slot = options.slot ?? slotArg;
      const target = options.target ?? targetArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!slot || !target) throw new Error('slot and target are required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusSwap(repoRoot, {
        member,
        slot,
        target,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('pin [slot] [target]')
  .description('Pin a candidate into an active slot (1..B)')
  .option('--slot <n>', 'Slot number (1..B)')
  .option('--target <id>', 'Target ID')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((slotArg, targetArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const slot = options.slot ?? slotArg;
      const target = options.target ?? targetArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!slot || !target) throw new Error('slot and target are required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusPin(repoRoot, {
        member,
        slot,
        target,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('park [target]')
  .description('Park a slot or candidate onto the Folded Shelf with an optional resume hint')
  .option('--target <id>', 'Slot number or ID')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--hint <text>', 'Optional resume hint')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((targetArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const target = options.target ?? targetArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!target) throw new Error('target slot or ID is required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusPark(repoRoot, {
        member,
        target,
        plane: options.plane ?? null,
        hint: options.hint ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('fold [items...]')
  .description('Non-destructively fold items into a custom fold_<ulid> or --into an existing container')
  .option('--items <csv>', 'Comma-separated item IDs or slot numbers')
  .option('--title <title>', 'Custom label for new fold')
  .option('--into <target>', 'Existing fold or initiative/task ID to overlay into')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((itemsArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const items = options.items
        ? String(options.items).split(',').map((s) => s.trim()).filter(Boolean)
        : (itemsArg ?? []);
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusFold(repoRoot, {
        member,
        items,
        title: options.title ?? null,
        into: options.into ?? null,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('unfold [foldId]')
  .description('Dissolve a manual fold or remove one --item from it without mutating canonical files')
  .option('--fold <id>', 'Fold ID (alternative to positional)')
  .option('--item <id>', 'Remove only this item from the fold')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((foldArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const foldId = options.fold ?? foldArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!foldId) throw new Error('fold ID is required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusUnfold(repoRoot, {
        member,
        foldId,
        item: options.item ?? null,
        plane: options.plane ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('plane [plane]')
  .description('Switch active plane (work | inbox)')
  .option('--plane <plane>', 'Target plane: work | inbox')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((planeArg, options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      const plane = options.plane ?? planeArg;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (!plane) throw new Error('plane (work | inbox) is required');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusPlane(repoRoot, { member, plane, breadth: options.breadth ?? null });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('bridge')
  .description('Jump between work and inbox planes while preserving a bridge frame')
  .requiredOption('--to <plane>', 'Destination plane: work | inbox')
  .requiredOption('--target <id>', 'Target ID on destination plane')
  .option('--from <plane>', 'Source plane: work | inbox')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusBridge(repoRoot, {
        member,
        toPlane: options.to,
        target: options.target,
        fromPlane: options.from ?? null,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('suggest')
  .description('Show non-binding clue-based fold suggestions')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox', 'inbox')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const manifest = loadManifest(repoRoot);
      const openInbox = listInboxItems({ repoRoot, workspace: member, status: 'open', includeAll: false, includeTaskStatus: false });
      const foldState = reduceFoldDefinitions(loadFocusEvents(repoRoot, member));
      const suggestions = suggestFolds({ member, plane: options.plane, manifest, openInbox, foldState });
      console.log(options.json ? JSON.stringify(suggestions, null, 2) : formatFocusSuggest(suggestions, options.plane));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('log')
  .description('Show recent focus/fold events for a member')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--limit <n>', 'Max events to show', '25')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const events = loadFocusEvents(repoRoot, member).slice(-Number(options.limit));
      console.log(options.json ? JSON.stringify(events, null, 2) : formatFocusLog(events));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('reset')
  .description('Reset navigation spine and pins on a plane (preserves manual fold definitions)')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--plane <plane>', 'Plane: work | inbox', 'work')
  .option('--breadth <n>', 'Override bounded breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const res = runFocusReset(repoRoot, {
        member,
        plane: options.plane,
        breadth: options.breadth ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatWhereAmI(res.view));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

focusCmd
  .command('breadth')
  .description('Read or update per-member bounded focus breadth (1..8) in content/vocab/members.yml')
  .option('--member <member>', 'Member name (defaults to $MEMBER)')
  .option('--work <n>', 'Set work plane max breadth (1..8)')
  .option('--inbox <n>', 'Set inbox plane max breadth (1..8)')
  .option('--both <n>', 'Set shared focus_breadth (1..8)')
  .option('--json', 'Output JSON')
  .action((options) => {
    try {
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const hasWrite = options.work !== undefined || options.inbox !== undefined || options.both !== undefined;
      const result = hasWrite
        ? setMemberFocusBreadth(repoRoot, member, {
            work: options.work ?? null,
            inbox: options.inbox ?? null,
            both: options.both ?? null,
          })
        : {
            member,
            work: resolveFocusBreadth(repoRoot, member, { plane: 'work' }),
            inbox: resolveFocusBreadth(repoRoot, member, { plane: 'inbox' }),
          };
      console.log(
        options.json
          ? JSON.stringify(result, null, 2)
          : `${result.member}: work=${result.work}, inbox=${result.inbox}`
      );
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

const questionCmd = program
  .command('question')
  .alias('questions')
  .description('Human question & upstream context ledger (passive capture + weekly ritual)');

questionCmd
  .command('log')
  .alias('add')
  .alias('capture')
  .description('Record a substantive human question and its upstream background context')
  .requiredOption('-q, --question <text>', 'The human question asked')
  .requiredOption('-b, --background <text>', 'Upstream context: what prompted asking this question now')
  .option('-k, --kind <kind>', 'Question kind (why | premise | tradeoff | counterfactual | architecture | risk | priority)', 'why')
  .option('--origin <text>', 'Concise upstream origin phrase or theme')
  .option('--locus <id>', 'Active task/initiative/artifact ID in focus (pass "none" to skip auto-inference)')
  .option('--no-locus', 'Disable automatic focus locus attachment')
  .option('--off-spine', 'Mark question as raised outside current focus spine (skips auto-locus binding)')
  .option('--ref <id>', 'Referenced artifact ID (repeatable)', collect, [])
  .option('--led-to <id>', 'Downstream artifact ID spawned by this question (repeatable)', collect, [])
  .option('--outcome <text>', 'Brief synthesis of what this question uncovered or changed')
  .option('--star', 'Star this question as a weekly upstream highlight')
  .option('--starred <bool>', 'Set starred status (true | false)')
  .option('--source <source>', 'Capture source (agent-passive | cli | ritual | board)', 'cli')
  .option('--member <member>', 'Member who asked the question (defaults to $MEMBER)')
  .option('--consent', 'Explicit authorization when the member has #prompt-privacy enabled in profile.md')
  .option('--asked-at <iso>', 'Override timestamp (ISO 8601 or YYYY-MM-DD)')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { logQuestion } = await import('./lib/questions.mjs');
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const starred =
        options.starred !== undefined
          ? String(options.starred).toLowerCase() === 'true'
          : Boolean(options.star);
      const res = logQuestion(repoRoot, {
        member,
        question: options.question,
        background: options.background,
        kind: options.kind,
        origin: options.origin ?? null,
        locus: options.locus === false ? 'none' : (options.locus ?? null),
        refs: options.ref ?? [],
        ledTo: options.ledTo ?? [],
        outcome: options.outcome ?? null,
        starred,
        source: options.source,
        consent: Boolean(options.consent),
        offSpine: Boolean(options.offSpine),
        ts: options.askedAt ?? null,
      });
      if (options.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const tag = res.deduped ? 'Already logged (deduped within 24h)' : 'Logged upstream question';
        console.log(`${tag}: ${res.question.id} (${res.question.member} · ${res.question.kind})`);
        console.log(`  Q: ${res.question.question}`);
        console.log(`  Background: ${res.question.background}`);
      }
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

questionCmd
  .command('list')
  .alias('ls')
  .description('List recorded questions for a member or across the team')
  .option('--member <member>', 'Member name (defaults to $MEMBER unless --all-members)')
  .option('--all-members', 'Include questions across all workspaces')
  .option('--since <date>', 'Start date inclusive (YYYY-MM-DD)')
  .option('--until <date>', 'End date inclusive (YYYY-MM-DD)')
  .option('--starred', 'Only show starred questions')
  .option('--status <status>', 'Filter status (open | answered | promoted | archived | all)')
  .option('--kind <kind>', 'Filter kind (why | premise | tradeoff | counterfactual | architecture | risk | priority)')
  .option('--limit <n>', 'Maximum items to return', '50')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { formatQuestionsList, listQuestions } = await import('./lib/questions.mjs');
      const member = options.allMembers ? null : (options.member ?? process.env.MEMBER);
      if (!options.allMembers && !member) {
        throw new Error('--member <member> or --all-members is required when MEMBER is not set in .env');
      }
      const items = listQuestions(repoRoot, {
        member,
        allMembers: Boolean(options.allMembers),
        since: options.since ?? null,
        until: options.until ?? null,
        starredOnly: Boolean(options.starred),
        status: options.status ?? null,
        kind: options.kind ?? null,
        limit: Number(options.limit),
      });
      console.log(options.json ? JSON.stringify(items, null, 2) : formatQuestionsList(items));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

questionCmd
  .command('show <id>')
  .description('Show a single recorded question by ID')
  .option('--member <member>', 'Optional member hint')
  .option('--json', 'Output JSON')
  .action(async (id, options) => {
    try {
      const { findQuestionById, formatQuestionsList } = await import('./lib/questions.mjs');
      const item = findQuestionById(repoRoot, id, options.member ?? process.env.MEMBER ?? null);
      console.log(options.json ? JSON.stringify(item, null, 2) : formatQuestionsList([item]));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

questionCmd
  .command('curate [id]')
  .description('Curate a question during weekly ritual or from Board UI (star, origin, outcome, status, lineage)')
  .option('--id <id>', 'Question ID (alternative to positional [id])')
  .option('--member <member>', 'Optional member hint')
  .option('--star', 'Mark as starred weekly highlight')
  .option('--unstar', 'Remove starred highlight')
  .option('--starred <bool>', 'Explicit boolean starred state (true | false)')
  .option('--origin <text>', 'Set or update concise upstream origin label')
  .option('--locus <id>', 'Set active locus artifact ID (or "none" to clear)')
  .option('--kind <kind>', 'Update question kind (why | premise | tradeoff | counterfactual | architecture | risk | priority)')
  .option('--question <text>', 'Refine question wording')
  .option('--background <text>', 'Refine upstream background context')
  .option('--outcome <text>', 'Record what asking this question uncovered or unlocked')
  .option('--ref <id>', 'Add referenced artifact ID (repeatable)', collect, [])
  .option('--led-to <id>', 'Add spawned artifact ID (repeatable)', collect, [])
  .option('--status <status>', 'Set status (open | answered | promoted | archived)')
  .option('--json', 'Output JSON')
  .action(async (idArg, options) => {
    try {
      const { curateQuestion, formatQuestionsList } = await import('./lib/questions.mjs');
      const targetId = idArg ?? options.id;
      if (!targetId) throw new Error('Question ID is required (pass <id> or --id <id>)');
      let starred;
      if (options.starred !== undefined) {
        starred = String(options.starred).toLowerCase() === 'true';
      } else if (options.star) {
        starred = true;
      } else if (options.unstar) {
        starred = false;
      }
      const res = curateQuestion(repoRoot, {
        id: targetId,
        member: options.member ?? process.env.MEMBER ?? null,
        starred,
        origin: options.origin,
        locus: options.locus,
        kind: options.kind,
        question: options.question,
        background: options.background,
        outcome: options.outcome,
        refs: options.ref?.length ? options.ref : undefined,
        ledTo: options.ledTo?.length ? options.ledTo : undefined,
        status: options.status,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatQuestionsList([res.question]));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

questionCmd
  .command('promote [id]')
  .description('Promote an upstream question into a canonical note, task, decision, playbook, or initiative')
  .option('--id <id>', 'Question ID (alternative to positional [id])')
  .option('--member <member>', 'Optional member hint')
  .option('--type <type>', 'Target artifact type (note | task | decision | playbook | initiative)', 'note')
  .option('--title <title>', 'Artifact title (defaults to question text)')
  .option('--area <area>', 'Area from content/vocab/areas.yml')
  .option('--owner <owner>', 'Artifact owner (defaults to question asker)')
  .option('--priority <priority>', 'Priority (do | plan | routine | drop)')
  .option('--iteration <week>', 'Iteration YYYY-WNN (for tasks)')
  .option('--target-workspace <member>', 'Promote into workspace/<member>/ instead of shared content/')
  .option('--field <pair>', 'Extra frontmatter key=val (repeatable)', collect, [])
  .option('--json', 'Output JSON')
  .action(async (idArg, options) => {
    try {
      const { promoteQuestion } = await import('./lib/questions.mjs');
      const targetId = idArg ?? options.id;
      if (!targetId) throw new Error('Question ID is required (pass <id> or --id <id>)');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const extraFields = parseExtraFields(options.field ?? []);
      if (options.area) extraFields.area = options.area;
      if (options.owner) extraFields.owner = options.owner;
      if (options.priority) extraFields.priority = options.priority;
      if (options.iteration) extraFields.iteration = options.iteration;

      const res = promoteQuestion(repoRoot, {
        id: targetId,
        member: options.member ?? process.env.MEMBER ?? null,
        type: options.type,
        title: options.title ?? null,
        extraFields,
        targetWorkspace: options.targetWorkspace ?? null,
      });
      if (options.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`Promoted ${res.question.id} → ${res.artifact.id} (${res.artifact.path})`);
      }
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

questionCmd
  .command('weekly')
  .alias('ritual')
  .alias('digest')
  .description('Generate weekly upstream question digest')
  .option('--since <date>', 'Window start YYYY-MM-DD (defaults to until - 7 days)')
  .option('--until <date>', 'Window end YYYY-MM-DD (defaults to today)')
  .option('--today <date>', 'Reference date YYYY-MM-DD')
  .option('--member <member>', 'Filter to a single member')
  .option('--json', 'Output deterministic JSON')
  .action(async (options) => {
    try {
      const { buildWeeklyQuestionsReport, formatWeeklyQuestionsReport } = await import('./lib/questions.mjs');
      if (manifestNeedsBuild(repoRoot)) buildIndexes(repoRoot);
      const report = buildWeeklyQuestionsReport(repoRoot, {
        today: options.today ?? null,
        since: options.since ?? null,
        until: options.until ?? null,
        member: options.member ?? null,
      });
      console.log(options.json ? JSON.stringify(report, null, 2) : formatWeeklyQuestionsReport(report));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

const tacitCmd = program
  .command('tacit')
  .alias('taste')
  .description('Tacit instruction, standard, taste & skill feedback loop (capture -> distill -> propagate -> evaluate)');

tacitCmd
  .command('capture')
  .alias('add')
  .description('Capture a tacit pattern or reinforce an existing one (supports --drift)')
  .option('-p, --pattern <text>', 'Concise statement of the instruction, standard, taste, or skill')
  .option('-e, --evidence <text>', 'Concrete session quote, artifact, or correction context', '')
  .option('-k, --kind <kind>', 'Tacit kind (instruction | standard | taste | skill)', 'taste')
  .option('-l, --layer <layer>', 'Target layer (personal | know-how | team-standard)', 'personal')
  .option('--severity <level>', 'Signal severity (low | normal | high)', 'normal')
  .option('--ref <id>', 'Related artifact ID (repeatable)', collect, [])
  .option('--watch <term>', 'Keyword for post-promotion drift pre-screening (repeatable)', collect, [])
  .option('--source <source>', 'Capture source (agent-passive | transcript-mine | cli | ritual)', 'cli')
  .option('--member <member>', 'Member whose tacit preference is captured (defaults to $MEMBER)')
  .option('--consent', 'Explicit authorization when member has #prompt-privacy in profile.md')
  .option('--drift', 'Mark as re-violation / drift against an already codified rule')
  .option('--id <id>', 'Existing tacit ID to reinforce directly')
  .option('--note <text>', 'Optional note on reinforcement or drift')
  .option('--ts <iso>', 'Override timestamp (ISO 8601)')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { captureTacit } = await import('./lib/tacit.mjs');
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const res = captureTacit(repoRoot, {
        member,
        pattern: options.pattern ?? '',
        evidence: options.evidence ?? '',
        kind: options.kind,
        layer: options.layer,
        severity: options.severity,
        refs: options.ref ?? [],
        watchTerms: options.watch ?? [],
        source: options.source,
        consent: Boolean(options.consent),
        drift: Boolean(options.drift),
        reinforceId: options.id ?? null,
        note: options.note ?? null,
        ts: options.ts ?? null,
      });
      if (options.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        const tag = res.deduped
          ? 'Already captured (deduped within 24h)'
          : res.reinforced
            ? `Reinforced tacit pattern (x${res.item.occurrences}${res.item.drift_count ? `, drift:${res.item.drift_count}` : ''})`
            : 'Captured tacit pattern';
        console.log(`${tag}: ${res.item.id} (${res.item.member} · ${res.item.kind} · ${res.item.status})`);
        console.log(`  Pattern: ${res.item.pattern}`);
      }
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('list')
  .alias('ls')
  .description('List recorded tacit patterns for a member or across the team')
  .option('--member <member>', 'Member name (defaults to $MEMBER unless --all-members)')
  .option('--all-members', 'Include tacit patterns across all workspaces')
  .option('--kind <kind>', 'Filter kind (instruction | standard | taste | skill)')
  .option('--layer <layer>', 'Filter layer (personal | know-how | team-standard)')
  .option('--status <status>', 'Filter status (captured | candidate | promoted | adopted | personal-only | rejected | archived | active | all)')
  .option('--since <date>', 'Updated on or after YYYY-MM-DD')
  .option('--limit <n>', 'Maximum items to return', '50')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { formatTacitList, listTacit } = await import('./lib/tacit.mjs');
      const member = options.allMembers ? null : (options.member ?? process.env.MEMBER);
      if (!options.allMembers && !member) {
        throw new Error('--member <member> or --all-members is required when MEMBER is not set in .env');
      }
      const items = listTacit(repoRoot, {
        member,
        allMembers: Boolean(options.allMembers),
        kind: options.kind ?? null,
        layer: options.layer ?? null,
        status: options.status ?? null,
        since: options.since ?? null,
        limit: Number(options.limit),
      });
      console.log(options.json ? JSON.stringify(items, null, 2) : formatTacitList(items));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('show <id>')
  .description('Show a single tacit pattern by ID')
  .option('--member <member>', 'Optional member hint')
  .option('--json', 'Output JSON')
  .action(async (id, options) => {
    try {
      const { findTacitById, formatTacitList } = await import('./lib/tacit.mjs');
      const item = findTacitById(repoRoot, id, options.member ?? process.env.MEMBER ?? null);
      console.log(options.json ? JSON.stringify(item, null, 2) : formatTacitList([item]));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('promote [id]')
  .description('Promote a tacit pattern to a rule, skill, or proposed team ADR')
  .option('--id <id>', 'Tacit ID (alternative to positional [id])')
  .option('--member <member>', 'Optional member hint')
  .option('--layer <layer>', 'Target layer (personal | know-how | team-standard)', 'know-how')
  .option('--target <ref>', 'Target path or artifact ID (e.g. .agents/skills/foo/SKILL.md)')
  .option('--graduation <kind>', 'Graduation target (rule | skill | adr | deterministic-guard)')
  .option('--watch <term>', 'Keyword for post-promotion drift pre-screening (repeatable)', collect, [])
  .option('--scaffold-decision', 'Scaffold a proposed ADR decision_* when promoting to team-standard')
  .option('--area <area>', 'Area from content/vocab/areas.yml when scaffolding a decision', 'Team')
  .option('--ref <id>', 'Additional related artifact ID (repeatable)', collect, [])
  .option('--note <text>', 'Promotion rationale')
  .option('--json', 'Output JSON')
  .action(async (idArg, options) => {
    try {
      const { promoteTacit } = await import('./lib/tacit.mjs');
      const targetId = idArg ?? options.id;
      if (!targetId) throw new Error('Tacit ID is required (pass <id> or --id <id>)');
      const res = promoteTacit(repoRoot, {
        id: targetId,
        member: options.member ?? process.env.MEMBER ?? null,
        layer: options.layer,
        targetRef: options.target ?? null,
        graduation: options.graduation ?? null,
        watchTerms: options.watch ?? [],
        refs: options.ref ?? [],
        note: options.note ?? null,
        scaffoldDecision: Boolean(options.scaffoldDecision),
        area: options.area ?? 'Team',
      });
      if (options.json) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`Promoted ${res.item.id} (${res.item.layer}) → ${res.item.target_ref}`);
      }
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('evaluate [id]')
  .alias('eval')
  .description('Record a team evaluation verdict on a promoted tacit rule/skill')
  .option('--id <id>', 'Tacit ID (alternative to positional [id])')
  .option('--member <member>', 'Optional owner hint')
  .option('--evaluator <member>', 'Evaluating member (defaults to $MEMBER)')
  .requiredOption('--verdict <verdict>', 'Evaluation verdict (adopt | revise | personal-only | reject)')
  .option('--layer <layer>', 'Optional updated layer (personal | know-how | team-standard)')
  .option('--note <text>', 'Evaluation rationale or revision note')
  .option('--json', 'Output JSON')
  .action(async (idArg, options) => {
    try {
      const { evaluateTacit, formatTacitList } = await import('./lib/tacit.mjs');
      const targetId = idArg ?? options.id;
      if (!targetId) throw new Error('Tacit ID is required (pass <id> or --id <id>)');
      const evaluator = options.evaluator ?? process.env.MEMBER;
      if (!evaluator) throw new Error('--evaluator <member> is required when MEMBER is not set in .env');
      const res = evaluateTacit(repoRoot, {
        id: targetId,
        member: options.member ?? null,
        evaluator,
        verdict: options.verdict,
        layer: options.layer,
        note: options.note ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatTacitList([res.item]));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('archive [id]')
  .description('Archive a tacit pattern')
  .option('--id <id>', 'Tacit ID (alternative to positional [id])')
  .option('--member <member>', 'Optional member hint')
  .option('--note <text>', 'Archive reason')
  .option('--json', 'Output JSON')
  .action(async (idArg, options) => {
    try {
      const { archiveTacit, formatTacitList } = await import('./lib/tacit.mjs');
      const targetId = idArg ?? options.id;
      if (!targetId) throw new Error('Tacit ID is required (pass <id> or --id <id>)');
      const res = archiveTacit(repoRoot, {
        id: targetId,
        member: options.member ?? process.env.MEMBER ?? null,
        note: options.note ?? null,
      });
      console.log(options.json ? JSON.stringify(res, null, 2) : formatTacitList([res.item]));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('weekly')
  .alias('digest')
  .description('Summarize tacit candidates, items awaiting team evaluation, and rule-drift alerts')
  .option('--since <date>', 'Window start YYYY-MM-DD (defaults to until - 7 days)')
  .option('--until <date>', 'Window end YYYY-MM-DD (defaults to today)')
  .option('--today <date>', 'Reference date YYYY-MM-DD')
  .option('--member <member>', 'Filter to a single member')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { buildWeeklyTacitSummary, formatWeeklyTacitText } = await import('./lib/tacit.mjs');
      const summary = buildWeeklyTacitSummary(repoRoot, {
        today: options.today ?? null,
        since: options.since ?? null,
        until: options.until ?? null,
        member: options.member ?? null,
      });
      console.log(options.json ? JSON.stringify(summary, null, 2) : formatWeeklyTacitText(summary));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

tacitCmd
  .command('mine')
  .description('Deterministically extract recent Antigravity/Claude correction turns and suspected drifts (read-only)')
  .option('--days <n>', 'Lookback window in days', '7')
  .option('--since <date>', 'Override start date inclusive (YYYY-MM-DD)')
  .option('--member <member>', 'Member whose transcripts are mined (defaults to $MEMBER)')
  .option('--limit <n>', 'Maximum candidate turns to return', '60')
  .option('--consent', 'Explicit authorization when member has #prompt-privacy in profile.md')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { formatTacitMineReport, mineLocalTranscripts } = await import('./lib/tacit.mjs');
      const member = options.member ?? process.env.MEMBER;
      if (!member) throw new Error('--member <member> is required when MEMBER is not set in .env');
      const report = mineLocalTranscripts(repoRoot, {
        member,
        days: Number(options.days),
        since: options.since ?? null,
        limit: Number(options.limit),
        consent: Boolean(options.consent),
      });
      console.log(options.json ? JSON.stringify(report, null, 2) : formatTacitMineReport(report));
    } catch (err) {
      console.error(JSON.stringify({ error: err.message }));
      process.exitCode = 1;
    }
  });

const securityCmd = program.command('security').description('Secret scanning, private-repo verification, and pre-commit/pre-push guardrails');

securityCmd
  .command('check')
  .description('Run secret & private-remote guardrails (used by .githooks/pre-commit and .githooks/pre-push)')
  .option('--staged', 'Scan staged git diff and paths (default when --pre-push is not set)')
  .option('--pre-push', 'Read git pre-push refs from stdin, scan unpushed commits, and verify remote repo privacy')
  .option('--remote <name>', 'Remote name for --pre-push', 'origin')
  .option('--url <url>', 'Remote URL for --pre-push')
  .option('--include-tests', 'Include test/example paths during scan')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { scanPrePushSecrets, scanStagedSecrets } = await import('./lib/secret-guard.mjs');
      let result;
      if (options.prePush) {
        const stdinText = !input.isTTY ? readFileSync(0, 'utf8') : '';
        result = await scanPrePushSecrets(repoRoot, {
          stdinText,
          remoteName: options.remote,
          remoteUrl: options.url,
          includeTests: Boolean(options.includeTests),
        });
      } else {
        result = scanStagedSecrets(repoRoot, {
          includeTests: Boolean(options.includeTests),
        });
      }

      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        if (result.findings.length > 0) {
          console.error(`Secret guard blocked ${result.findings.length} finding(s):`);
          for (const f of result.findings) {
            console.error(`  - [${f.rule_id}] ${f.path || '(diff)'}${f.line ? `:${f.line}` : ''} — ${f.message} (${f.masked_preview})`);
          }
          console.error('Move secrets to .env (gitignored) or redact them. Intentional audit-log exceptions can be marked with `hey-secret:allow`.');
        }
        if (result.privacy && !result.privacy.ok) {
          console.error(result.privacy.message);
        }
        if (result.ok) {
          console.log(options.prePush ? 'Security pre-push check passed.' : 'Security staged check passed.');
        }
      }
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      console.error(`Security check failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

securityCmd
  .command('scan')
  .description('Scan tracked files, staged changes, or a commit range for secrets or key files')
  .option('--staged', 'Scan staged diff')
  .option('--range <revRange>', 'Scan a git commit range (e.g. origin/main..HEAD)')
  .option('--all', 'Scan all tracked files in the repository (default)')
  .option('--include-tests', 'Include test/example paths during scan')
  .option('--json', 'Output JSON')
  .action(async (options) => {
    try {
      const { scanRepoSecrets } = await import('./lib/secret-guard.mjs');
      const result = scanRepoSecrets(repoRoot, {
        staged: Boolean(options.staged),
        range: options.range || null,
        includeTests: Boolean(options.includeTests),
      });
      if (options.json) {
        console.log(JSON.stringify(result, null, 2));
      } else if (result.findings.length === 0) {
        console.log('Secret scan passed: 0 findings.');
      } else {
        console.error(`Secret scan found ${result.findings.length} issue(s):`);
        for (const f of result.findings) {
          console.error(`  - [${f.rule_id}] ${f.path || '(diff)'}${f.line ? `:${f.line}` : ''} — ${f.message} (${f.masked_preview})`);
        }
      }
      if (!result.ok) process.exitCode = 1;
    } catch (error) {
      console.error(`Security scan failed: ${error.message}`);
      process.exitCode = 1;
    }
  });

program.parseAsync(process.argv).catch((error) => {
  console.error(error);
  process.exit(1);
});
