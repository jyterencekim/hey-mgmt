import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  applySetup,
  buildSetupWizardSpec,
  buildTeammateJoinPrompts,
  completeGithubOnboarding,
  configureGlobalAgentLinks,
  inspectGithubOnboarding,
  inspectGitRemotes,
  inspectGlobalAgentLinks,
  inspectSetupStatus,
  isUpstreamTemplateRemote,
  parseEnvFile,
  parseGithubRepoTarget,
  readTeamSetupStamp,
  rehomeGitRemotes,
  updateWizardState,
  upsertEnvVariables,
} from '../desk-setup.mjs';

let sandboxDir;

function writeFile(filePath, content) {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function buildStarterFixture(root) {
  writeFile(
    resolve(root, '.env.example'),
    [
      'MEMBER=lead',
      'LANGUAGE=en',
      'HEY_TONE=concise',
      '# SLACK_BOT_TOKEN=xoxb-placeholder',
      '# NOTION_TOKEN=ntn_placeholder',
    ].join('\n') + '\n',
  );
  writeFile(
    resolve(root, 'content', 'vocab', 'members.yml'),
    [
      '# Roster',
      'interaction_preference_default: balanced',
      'members:',
      '  - name: lead',
      '    role: lead',
      '    interaction_preference: balanced',
      '  - name: member',
      '    role: engineer',
      '    interaction_preference: balanced',
      '  - name: guest',
      '    role: external-advisor',
      '  - name: team',
      '    role: shared',
      '  - name: system',
      '    role: agent-runtime',
      '  - name: agent',
      '    role: automation',
    ].join('\n') + '\n',
  );
  writeFile(
    resolve(root, 'content', 'vocab', 'areas.yml'),
    'areas:\n  - name: Core\n    description: Core services\n  - name: Team\n    description: Team OS\n',
  );
  writeFile(resolve(root, 'content', 'vocab', 'tags.yml'), 'tags:\n  - Onboarding\n  - Operations\n');
  writeFile(resolve(root, 'content', 'vocab', 'entities.yml'), 'entities:\n  - canonical: HeyMgmt\n    type: module\n');
  writeFile(
    resolve(root, 'content', 'vocab', 'repos.yml'),
    [
      'orgs:',
      '  - id: example-org',
      '    relationship: primary',
      '  - id: local',
      '    relationship: local',
      'repos:',
      '  - name: hey-mgmt',
      '    org: example-org',
      '    status: active',
      '  - name: core-service',
      '    org: example-org',
      '    status: active',
      '  - name: app-frontend',
      '    org: example-org',
      '    status: active',
      'situations:',
      '  - id: app-delivery',
      '    when: Building features',
      '    targets:',
      '      - repo: core-service',
      '        mode: primary',
      '      - repo: app-frontend',
      '        mode: primary',
    ].join('\n') + '\n',
  );
  writeFile(resolve(root, 'content', 'policies', 'governance.yml'), 'version: 1\nsources_policy:\n  decision:\n    min_refs: 2\n');
  writeFile(
    resolve(root, 'content', 'policies', 'external-activity.yml'),
    'sources:\n  slack:\n    enabled: false\napproval:\n  artifact_owner_fallback: lead\nlogging:\n  fallback_workspace: lead\n',
  );
  writeFile(
    resolve(root, 'content', 'policies', 'meeting-ingestion.yml'),
    'defaults:\n  default_owner: lead\nmembers:\n  lead:\n    gmail_addresses: [lead@example.com]\n  member:\n    gmail_addresses: [member@example.com]\n',
  );
  writeFile(
    resolve(root, 'workspace', 'system', 'config', 'external-activity.yml'),
    'collector:\n  dm_allowlist: [lead, member]\napproval:\n  default_approver: lead\nmembers:\n  lead:\n    slack_user_id: ""\n  member:\n    slack_user_id: ""\n',
  );
  writeFile(resolve(root, 'workspace', 'lead', 'profile.md'), '# Lead\n');
  writeFile(resolve(root, 'workspace', 'member', 'profile.md'), '# Member\n');
  writeFile(
    resolve(root, 'content', 'goals', 'goal_team-os.md'),
    `---\nid: goal_team-os\ntype: goal\ntitle: Adopt Team OS\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: lead\narea: Team\n---\n\n## Outcome\nTest.\n`,
  );
  writeFile(
    resolve(root, 'content', 'initiatives', '2026', '11', 'initiative_onboarding.md'),
    `---\nid: initiative_onboarding\ntype: initiative\ntitle: Onboarding\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: lead\narea: Team\nx_initiative_kind: ops\ndefinition_of_done:\n  - Complete onboarding\nrelations:\n  - type: contributes_to\n    target: goal_team-os\n---\n\n## Objective\nTest.\n`,
  );
  writeFile(
    resolve(root, 'content', 'tasks', '2026', '11', 'task_starter-check.md'),
    `---\nid: task_starter-check\ntype: task\ntitle: Starter check\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: ready\nowner: member\narea: Team\npriority: do\niteration: 2026-W47\ndefinition_of_done:\n  - Verify setup\nrelations:\n  - type: child_of\n    target: initiative_onboarding\n---\n\n## Steps\nVerify.\n`,
  );
  writeFile(
    resolve(root, 'content', 'decisions', 'decision_starter-adr.md'),
    `---\nid: decision_starter-adr\ntype: decision\ntitle: Starter ADR\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\ndecision_status: accepted\nowners:\n  - lead\nwatchers:\n  - member\narea: Core\nsources:\n  - kind: doc\n    ref: README.md\n    title: README\n  - kind: doc\n    ref: ARCHITECTURE.md\n    title: Architecture\n---\n\n## Context\nStarter.\n`,
  );
  writeFile(
    resolve(root, 'content', 'playbooks', 'playbook_starter-guide.md'),
    `---\nid: playbook_starter-guide\ntype: playbook\ntitle: Starter Guide\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nplaybook_version: "1.0.0"\nstatus: active\nowner: lead\narea: Team\n---\n\n## Steps\nGuide.\n`,
  );
  writeFile(
    resolve(root, 'content', 'notes', '2026', '11', 'note_starter-note.md'),
    `---\nid: note_starter-note\ntype: note\ntitle: Starter Note\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: member\narea: Team\n---\n\n## Summary\nNote.\n`,
  );
  writeFile(
    resolve(root, 'content', 'meetings', '2026', '11', 'meeting_starter-sync.md'),
    `---\nid: meeting_starter-sync\ntype: meeting\ntitle: Starter Sync\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstart_at: '2026-11-05T10:00:00Z'\nend_at: '2026-11-05T11:00:00Z'\nstatus: active\nowner: lead\nattendees:\n  - lead\n  - member\narea: Team\n---\n\n## Notes\nSync.\n`,
  );
}

describe('desk-setup', () => {
  beforeEach(() => {
    sandboxDir = resolve(tmpdir(), `desk-setup-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(sandboxDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('upserts .env variables while preserving comments and unrelated secrets', () => {
    const repo = resolve(sandboxDir, 'repo');
    buildStarterFixture(repo);
    const envPath = resolve(repo, '.env');

    const first = upsertEnvVariables(envPath, {
      MEMBER: 'mina',
      LANGUAGE: 'ko',
      SLACK_BOT_TOKEN: 'xoxb-secret-123',
    });
    assert.deepEqual(first.updated_keys, ['MEMBER', 'LANGUAGE', 'SLACK_BOT_TOKEN']);
    assert.equal(JSON.stringify(first).includes('xoxb-secret-123'), false);

    upsertEnvVariables(envPath, { HEY_TONE: 'coaching', LANGUAGE: 'en' });
    const parsed = parseEnvFile(envPath);
    assert.equal(parsed.MEMBER, 'mina');
    assert.equal(parsed.LANGUAGE, 'en');
    assert.equal(parsed.HEY_TONE, 'coaching');
    assert.equal(parsed.SLACK_BOT_TOKEN, 'xoxb-secret-123');
    assert.match(readFileSync(envPath, 'utf8'), /# NOTION_TOKEN=ntn_placeholder/);
  });

  it('detects starter init state vs initialized join state', () => {
    const repo = resolve(sandboxDir, 'hey-mgmt');
    buildStarterFixture(repo);

    const before = inspectSetupStatus(repo, { scanParent: false, skipRemoteCheck: true });
    assert.equal(before.needs_bootstrap, true);
    assert.equal(before.is_starter_state, true);
    assert.equal(before.mode_recommendation, 'init');
    assert.equal(before.members.external.length, 1);
    assert.equal(before.members.external[0].name, 'guest');
    assert.equal(typeof before.detected_timezone, 'string');
  });

  it('applies init mode with starter pruning, sibling scan, and clean validation, then supports join mode', () => {
    const repo = resolve(sandboxDir, 'custom-mgmt');
    const sibling = resolve(sandboxDir, 'core-api');
    buildStarterFixture(repo);
    mkdirSync(resolve(sibling, '.git'), { recursive: true });
    mkdirSync(resolve(repo, 'index', 'kg-encoded'), { recursive: true });
    writeFileSync(
      resolve(repo, 'index', 'kg-encoded', 'task_archived-starter-orphan.yml'),
      'schema: kg-encoded/v1\nsource_id: mgmt:task_archived-starter-orphan\nsource_path: content/tasks/2026/01/task_archived-starter-orphan.md\nsource_sha256: placeholder\nencoded_by: member:lead\nencoded_at: 2026-12-08\nsummary: "Orphan starter IR"\n',
      'utf8',
    );

    const res = applySetup(repo, {
      mode: 'init',
      member: 'mina',
      role: 'engineering-lead',
      lang: 'ko',
      tone: 'warm',
      tz: 'America/New_York',
      areas: 'Growth,Research',
      pruneStarters: true,
      scanSiblings: true,
      runUpgrade: true,
    });

    assert.equal(res.ok, true);
    assert.equal(res.mode, 'init');
    assert.equal(res.tone, 'coaching');
    assert.equal(res.timezone, 'America/New_York');
    assert.equal(res.synced_repos_vocab, true);
    assert.deepEqual(res.pruned_encoded_orphans, ['index/kg-encoded/task_archived-starter-orphan.yml']);
    assert.equal(existsSync(resolve(repo, 'index', 'kg-encoded', 'task_archived-starter-orphan.yml')), false);
    assert.equal(res.validation.errors, 0);
    assert.equal(res.validation.warnings, 0);
    assert.equal(existsSync(resolve(repo, 'workspace', 'lead')), false);
    assert.equal(existsSync(resolve(repo, 'workspace', 'member')), false);
    assert.equal(existsSync(resolve(repo, 'workspace', 'mina', 'profile.md')), true);
    assert.equal(existsSync(resolve(repo, 'workspace', 'mina', 'inbox', 'discarded')), false);
    assert.match(readFileSync(resolve(repo, 'workspace', 'mina', 'profile.md'), 'utf8'), /\| custom-mgmt \| Owner \|/);
    assert.equal(existsSync(resolve(repo, 'workspace', 'mina', 'repos.yml')), true);
    assert.match(readFileSync(resolve(repo, 'workspace', 'mina', 'repos.yml'), 'utf8'), /core-api/);
    assert.match(readFileSync(resolve(repo, 'content', 'tasks', '2026', '11', 'task_starter-check.md'), 'utf8'), /owner: mina/);
    assert.match(readFileSync(resolve(repo, 'content', 'goals', 'goal_team-os.md'), 'utf8'), /owner: mina/);
    assert.match(readFileSync(resolve(repo, 'content', 'decisions', 'decision_starter-adr.md'), 'utf8'), /- mina/);
    assert.match(readFileSync(resolve(repo, 'content', 'playbooks', 'playbook_starter-guide.md'), 'utf8'), /owner: mina/);
    assert.match(readFileSync(resolve(repo, 'content', 'notes', '2026', '11', 'note_starter-note.md'), 'utf8'), /owner: mina/);
    assert.match(readFileSync(resolve(repo, 'content', 'meetings', '2026', '11', 'meeting_starter-sync.md'), 'utf8'), /owner: mina/);
    assert.equal(parseEnvFile(resolve(repo, '.env')).TZ, 'America/New_York');
    const reposYml = readFileSync(resolve(repo, 'content', 'vocab', 'repos.yml'), 'utf8');
    assert.match(reposYml, /name: custom-mgmt/);
    assert.match(reposYml, /name: core-api/);
    assert.doesNotMatch(reposYml, /name: core-service/);
    assert.doesNotMatch(reposYml, /name: app-frontend/);
    assert.equal(existsSync(resolve(repo, 'index', 'manifest.jsonl')), true);
    assert.equal(existsSync(resolve(repo, '.hey', 'catalog.sqlite')), true);

    const statusAfter = inspectSetupStatus(repo, { scanParent: false, skipRemoteCheck: true });
    assert.equal(statusAfter.needs_bootstrap, false);
    assert.equal(statusAfter.is_starter_state, false);
    assert.equal(statusAfter.mode_recommendation, 'join');
    assert.equal(statusAfter.env.timezone, 'America/New_York');
    assert.match(readFileSync(resolve(repo, 'workspace', 'mina', 'profile.md'), 'utf8'), /Mode: `ask-sensitive`/);

    // Stage 2 wizard surfaces ask-sensitive as the default disclosure policy
    const wizard = buildSetupWizardSpec(repo, { scanParent: false, skipRemoteCheck: true });
    const stage2Field = wizard.stages?.[1]?.fields?.find((f) => f.key === 'disclosure');
    assert.equal(stage2Field?.default, 'ask-sensitive');

    // Preserve a secret across a join setup and honor explicit --disclosure outcomes-only
    upsertEnvVariables(resolve(repo, '.env'), { NOTION_TOKEN: 'ntn-keep-me' });
    const joinRes = applySetup(repo, {
      mode: 'join',
      member: 'liam',
      lang: 'en',
      tone: 'terse',
      disclosure: 'outcomes-only',
      scanSiblings: false,
      runUpgrade: true,
    });
    assert.equal(joinRes.ok, true);
    assert.equal(joinRes.mode, 'join');
    assert.equal(joinRes.tone, 'concise');
    const envAfterJoin = parseEnvFile(resolve(repo, '.env'));
    assert.equal(envAfterJoin.MEMBER, 'liam');
    assert.equal(envAfterJoin.NOTION_TOKEN, 'ntn-keep-me');

    // --no-env (updateEnv: false) preserves existing .env member and bridge_prompt is populated
    const noEnvJoin = applySetup(repo, {
      mode: 'join',
      member: 'noah',
      lang: 'en',
      tone: 'balanced',
      updateEnv: false,
      scanSiblings: false,
      runUpgrade: false,
    });
    assert.equal(noEnvJoin.ok, true);
    assert.deepEqual(noEnvJoin.env_updated_keys, []);
    assert.equal(parseEnvFile(resolve(repo, '.env')).MEMBER, 'liam');
    assert.match(noEnvJoin.bridge_prompt.doc_ref, /CROSS_REPO_BRIDGE\.md$/);
  });

  it('detects upstream hey-mgmt template remote, re-homes safely, blocks upstream push, and builds 5-stage wizard spec', () => {
    assert.equal(isUpstreamTemplateRemote('https://github.com/jyterencekim/hey-mgmt.git'), true);
    assert.equal(isUpstreamTemplateRemote('git@github.com:jyterencekim/hey-mgmt.git'), true);
    assert.equal(isUpstreamTemplateRemote('git@github.com:acme/acme-mgmt.git'), false);

    const repo = resolve(sandboxDir, 'orbit-mgmt');
    buildStarterFixture(repo);
    execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/jyterencekim/hey-mgmt.git'], { stdio: 'ignore' });

    const wizardBefore = buildSetupWizardSpec(repo, { scanParent: false });
    assert.equal(wizardBefore.wizard_version, 3);
    assert.equal(wizardBefore.experience_modes.default, 'plain');
    assert.equal(typeof wizardBefore.stages[0].plain_title_ko, 'string');
    assert.ok(Array.isArray(wizardBefore.stages[1].plain_fields));
    assert.equal(wizardBefore.entry_mode, 'init');
    assert.equal(wizardBefore.preflight.needs_rehome, true);
    assert.equal(wizardBefore.state.next_stage_number, 1);
    assert.equal(wizardBefore.state.day2_mode, false);
    assert.equal(wizardBefore.stages.length, 5);
    assert.equal(wizardBefore.stages[0].stage, 1);
    assert.equal(wizardBefore.stages[4].stage, 5);

    // Safeguard: even before re-homing, syncReposVocab never writes org jyterencekim into a cloned team repo
    const preRehomeApply = applySetup(repo, {
      mode: 'init',
      member: 'hana',
      lang: 'ko',
      tone: 'balanced',
      tz: 'Asia/Seoul',
      pruneStarters: true,
      scanSiblings: false,
      runUpgrade: false,
    });
    assert.equal(preRehomeApply.ok, true);
    assert.doesNotMatch(readFileSync(resolve(repo, 'content', 'vocab', 'repos.yml'), 'utf8'), /jyterencekim/);

    // Re-home to local-only first: origin removed, upstream pushurl=DISABLED
    const localRehome = rehomeGitRemotes(repo, { localOnly: true });
    assert.equal(localRehome.mode, 'local-only');
    assert.equal(localRehome.remotes.origin_url, null);
    assert.equal(localRehome.remotes.upstream_url, 'https://github.com/jyterencekim/hey-mgmt.git');
    assert.equal(localRehome.remotes.upstream_push_url, 'DISABLED');
    assert.equal(localRehome.teammate_join_prompt, null);

    // Re-home to team origin: origin set, upstream stays DISABLED, prompts populated
    const teamRehome = rehomeGitRemotes(repo, { origin: 'git@github.com:orbit-labs/orbit-mgmt.git' });
    assert.equal(teamRehome.mode, 'custom-origin');
    assert.equal(teamRehome.remotes.origin_url, 'git@github.com:orbit-labs/orbit-mgmt.git');
    assert.equal(teamRehome.remotes.upstream_push_url, 'DISABLED');
    assert.equal(teamRehome.remotes.needs_rehome, false);
    assert.match(teamRehome.teammate_join_prompt.ko, /orbit-labs\/orbit-mgmt\.git/);
    assert.match(teamRehome.bridge_prompt.doc_ref, /^https:\/\/github\.com\/orbit-labs\/orbit-mgmt\/blob\/main\/docs\/CROSS_REPO_BRIDGE\.md$/);

    const remotesAfter = inspectGitRemotes(repo);
    assert.equal(remotesAfter.needs_rehome, false);
    assert.equal(remotesAfter.upstream_push_url, 'DISABLED');

    const joinPrompts = buildTeammateJoinPrompts(repo);
    assert.ok(joinPrompts.plain_ko.includes('Git을 써본 적이 없으니'));
    assert.ok(joinPrompts.plain_en.includes('never used Git before'));
    assert.ok(joinPrompts.onboarding_message_ko.includes('문서(Documents)'));
    assert.ok(joinPrompts.onboarding_message_ko.includes('웹 브라우저'));
    assert.ok(joinPrompts.onboarding_message_en.includes('Documents'));
  });

  it('inspects, applies, idempotently updates, and removes global agent pointers without touching user rules', () => {
    const repo = resolve(sandboxDir, 'global-link-mgmt');
    const fakeHome = resolve(sandboxDir, 'fake-home');
    mkdirSync(repo, { recursive: true });
    mkdirSync(resolve(fakeHome, '.claude'), { recursive: true });
    writeFile(
      resolve(fakeHome, '.claude', 'CLAUDE.md'),
      '# My Custom Rules\nKeep answers concise.\n',
    );
    buildStarterFixture(repo);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });

    const statusBefore = inspectGlobalAgentLinks(repo, { homeDir: fakeHome });
    const claudeBefore = statusBefore.find((s) => s.target === 'claude');
    assert.equal(claudeBefore.file_exists, true);
    assert.equal(claudeBefore.linked, false);

    // Apply with auto-detection: only .claude exists in fakeHome, so .gemini/.codex should NOT be created
    const applied = configureGlobalAgentLinks(repo, { homeDir: fakeHome });
    assert.equal(applied.ok, true);
    assert.deepEqual(applied.targets, ['claude']);
    assert.equal(existsSync(resolve(fakeHome, '.gemini', 'GEMINI.md')), false);

    const claudeContent = readFileSync(resolve(fakeHome, '.claude', 'CLAUDE.md'), 'utf8');
    assert.ok(claudeContent.includes('# My Custom Rules'));
    assert.ok(claudeContent.includes('<!-- hey-mgmt:global-desk:start -->'));
    assert.ok(claudeContent.includes(repo));

    // Re-applying is idempotent (exactly 1 marker block)
    configureGlobalAgentLinks(repo, { homeDir: fakeHome });
    const claudeContentAgain = readFileSync(resolve(fakeHome, '.claude', 'CLAUDE.md'), 'utf8');
    assert.equal(claudeContentAgain.match(/<!-- hey-mgmt:global-desk:start -->/g)?.length, 1);

    // Remove via CLI with --home-dir
    const removedRaw = execFileSync(
      process.execPath,
      [
        resolve(process.cwd(), 'scripts/hey.mjs'),
        'setup',
        'global-link',
        '--remove',
        '--home-dir',
        fakeHome,
        '--json',
      ],
      { cwd: repo, env: { ...process.env, HEY_REPO_ROOT: repo }, encoding: 'utf8' },
    );
    const removed = JSON.parse(removedRaw);
    assert.equal(removed.ok, true);
    assert.equal(removed.action, 'removed');

    const claudeAfter = readFileSync(resolve(fakeHome, '.claude', 'CLAUDE.md'), 'utf8');
    assert.ok(claudeAfter.includes('# My Custom Rules'));
    assert.equal(claudeAfter.includes('hey-mgmt:global-desk:start'), false);
  });

  it('auto-configures Git author identity and scaffolds teammates for first-time Git users', () => {
    const repo = resolve(sandboxDir, 'novice-team-mgmt');
    const emptyHome = resolve(sandboxDir, 'empty-home');
    mkdirSync(repo, { recursive: true });
    mkdirSync(emptyHome, { recursive: true });
    buildStarterFixture(repo);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });

    const prevHome = process.env.HOME;
    const prevNoSystem = process.env.GIT_CONFIG_NOSYSTEM;
    const prevGlobal = process.env.GIT_CONFIG_GLOBAL;
    process.env.HOME = emptyHome;
    process.env.GIT_CONFIG_NOSYSTEM = '1';
    process.env.GIT_CONFIG_GLOBAL = resolve(emptyHome, '.gitconfig-missing');

    try {
      const before = inspectSetupStatus(repo, { scanParent: false, skipRemoteCheck: true });
      assert.equal(before.tools.git.identity_configured, false);
      assert.equal(before.git.sync_mode, 'local-git');

      const applied = applySetup(repo, {
        mode: 'init',
        member: 'jimin',
        role: 'pm',
        lang: 'ko',
        tone: 'balanced',
        tz: 'Asia/Seoul',
        areas: 'Planning,Ops,Team',
        teammates: 'hyunwoo:ops,soyeon:design',
        pruneStarters: true,
        localOnly: true,
        scanSiblings: false,
        runUpgrade: false,
      });

      assert.equal(applied.ok, true);
      assert.equal(applied.git_identity.user_name, 'Jimin');
      assert.equal(applied.git_identity.user_email, 'jimin@users.noreply.local');
      assert.equal(applied.git_identity.auto_configured, true);
      assert.equal(applied.added_teammates.length, 2);
      assert.ok(existsSync(resolve(repo, 'workspace/hyunwoo/profile.md')));
      assert.ok(existsSync(resolve(repo, 'workspace/soyeon/profile.md')));

      const after = inspectSetupStatus(repo, { scanParent: false, skipRemoteCheck: true });
      assert.equal(after.tools.git.identity_configured, true);

      // Verify git commit succeeds cleanly even with empty HOME and no global git config
      execFileSync('git', ['add', 'content', 'workspace'], {
        cwd: repo,
        env: { ...process.env, HOME: emptyHome, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: resolve(emptyHome, '.gitconfig-missing') },
        stdio: 'ignore',
      });
      execFileSync('git', ['commit', '-m', 'Initial novice desk'], {
        cwd: repo,
        env: { ...process.env, HOME: emptyHome, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: resolve(emptyHome, '.gitconfig-missing') },
        stdio: 'ignore',
      });
      const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
      assert.ok(sha.length >= 7);

      // Verify explicit --git-name and --git-email override via CLI
      execFileSync(
        process.execPath,
        [
          resolve(process.cwd(), 'scripts/hey.mjs'),
          'setup',
          'apply',
          '--mode',
          'join',
          '--member',
          'jimin',
          '--lang',
          'ko',
          '--tone',
          'balanced',
          '--tz',
          'Asia/Seoul',
          '--git-name',
          'Jimin Kim',
          '--git-email',
          'jimin@example.com',
          '--no-repos-scan',
          '--no-upgrade',
          '--json',
        ],
        { cwd: repo, env: { ...process.env, HEY_REPO_ROOT: repo }, encoding: 'utf8' },
      );
      assert.equal(execFileSync('git', ['config', 'user.name'], { cwd: repo, encoding: 'utf8' }).trim(), 'Jimin Kim');
      assert.equal(execFileSync('git', ['config', 'user.email'], { cwd: repo, encoding: 'utf8' }).trim(), 'jimin@example.com');
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevNoSystem === undefined) delete process.env.GIT_CONFIG_NOSYSTEM;
      else process.env.GIT_CONFIG_NOSYSTEM = prevNoSystem;
      if (prevGlobal === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prevGlobal;
    }
  });

  it('tracks stateful 5-stage wizard progress, stamps x_team_setup in governance.yml, and supports join + --next-only', () => {
    const repo = resolve(sandboxDir, 'stateful-mgmt');
    buildStarterFixture(repo);
    execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' });
    execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'https://github.com/jyterencekim/hey-mgmt.git'], { stdio: 'ignore' });

    const s0 = buildSetupWizardSpec(repo, { scanParent: false });
    assert.equal(s0.state.next_stage_number, 1);
    assert.equal(s0.state.day2_mode, false);

    rehomeGitRemotes(repo, { localOnly: true });
    const s1 = buildSetupWizardSpec(repo, { scanParent: false, nextOnly: true });
    assert.deepEqual(s1.state.completed_stages, [1]);
    assert.equal(s1.state.next_stage_number, 2);
    assert.equal(s1.stages.length, 1);
    assert.equal(s1.stages[0].stage, 2);

    applySetup(repo, {
      mode: 'init',
      member: 'lead',
      lang: 'ko',
      tone: 'balanced',
      tz: 'Asia/Seoul',
      pruneStarters: true,
      scanSiblings: false,
      runUpgrade: false,
    });

    const teamStamp = readTeamSetupStamp(repo);
    assert.ok(teamStamp);
    assert.equal(teamStamp.initialized_by, 'lead');

    // Even after Stage 2 apply flips needs_bootstrap=false, Stages 3-5 remain pending until completed/skipped
    const s2 = buildSetupWizardSpec(repo, { scanParent: false });
    assert.deepEqual(s2.state.completed_stages, [1, 2]);
    assert.equal(s2.state.next_stage_number, 3);
    assert.equal(s2.state.day2_mode, false);

    updateWizardState(repo, { skipStages: [3] });
    updateWizardState(repo, { completeStages: [4, 5] });
    const s5 = buildSetupWizardSpec(repo, { scanParent: false });
    assert.equal(s5.state.is_complete, true);
    assert.equal(s5.state.day2_mode, true);
    assert.equal(s5.state.next_stage_number, null);
    assert.equal(s5.state.next_stage, null);

    // Teammate cloning an already-initialized repo (no local .env, founder named lead) still detects join mode
    rmSync(resolve(repo, '.env'), { force: true });
    rmSync(resolve(repo, '.hey'), { recursive: true, force: true });
    const joinStatus = inspectSetupStatus(repo, { scanParent: false, skipRemoteCheck: true });
    assert.equal(joinStatus.is_starter_state, false);
    assert.equal(joinStatus.mode_recommendation, 'join');
    const joinSpec = buildSetupWizardSpec(repo, { scanParent: false });
    assert.equal(joinSpec.entry_mode, 'join');
    assert.ok(joinSpec.state.completed_stages.includes(1));
    assert.equal(joinSpec.state.next_stage_number, 2);
  });

  it('parses GitHub repo targets across HTTPS, SSH, shorthand, and rejects local paths', () => {
    assert.deepEqual(parseGithubRepoTarget('https://github.com/acme-org/team-mgmt.git'), {
      host: 'github.com',
      owner: 'acme-org',
      repo: 'team-mgmt',
      full_name: 'acme-org/team-mgmt',
      https_url: 'https://github.com/acme-org/team-mgmt.git',
    });
    assert.equal(parseGithubRepoTarget('git@github.com:acme-org/team-mgmt.git')?.full_name, 'acme-org/team-mgmt');
    assert.equal(parseGithubRepoTarget('acme-org/team-mgmt')?.full_name, 'acme-org/team-mgmt');
    assert.equal(parseGithubRepoTarget('/Users/lead/origin/team-mgmt.git'), null);
    assert.equal(parseGithubRepoTarget('./relative-repo'), null);
  });

  it('completes low-friction GitHub onboarding: clipboard web login, git identity sync, and pending invite acceptance', () => {
    const repo = resolve(sandboxDir, 'gh-onboard');
    buildStarterFixture(repo);

    let authed = false;
    let orgInviteAccepted = false;
    let repoInviteAccepted = false;
    const gitConfig = new Map();
    const calls = [];

    const mockRunner = (cmd, args, _cwd, opts = {}) => {
      calls.push({ cmd, args, input: opts.input });
      const joined = `${cmd} ${args.join(' ')}`;
      if (joined === 'gh --version') return { ok: true, status: 0, stdout: 'gh version 2.89.0\n', stderr: '', output: 'gh version 2.89.0' };
      if (joined === 'git-credential-manager --version') return { ok: true, status: 0, stdout: '2.6.0\n', stderr: '', output: '2.6.0' };
      if (joined === 'gh auth status -h github.com') {
        return authed
          ? { ok: true, status: 0, stdout: 'Logged in to github.com\n', stderr: '', output: 'Logged in' }
          : { ok: false, status: 1, stdout: '', stderr: 'not logged in', output: 'not logged in' };
      }
      if (cmd === 'gh' && args[0] === 'auth' && args[1] === 'login') {
        assert.ok(args.includes('--web'));
        assert.ok(args.includes('--clipboard'));
        assert.equal(opts.input, '\n');
        authed = true;
        return { ok: true, status: 0, stdout: '! First copy your one-time code: 1234-5678\n', stderr: '', output: '1234-5678' };
      }
      if (joined === 'gh auth setup-git -h github.com') {
        return { ok: true, status: 0, stdout: '', stderr: '', output: '' };
      }
      if (joined === 'gh api /user') {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify({ login: 'jimin-pm', id: 4242, name: 'Jimin Kim', email: null }),
          stderr: '',
          output: '',
        };
      }
      if (joined === 'gh api /user/emails') {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify([{ email: 'jimin@acme.test', primary: true, verified: true }]),
          stderr: '',
          output: '',
        };
      }
      if (joined === 'gh api /user/memberships/orgs?state=pending') {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify(orgInviteAccepted ? [] : [{ organization: { login: 'acme-org' }, role: 'member', state: 'pending' }]),
          stderr: '',
          output: '',
        };
      }
      if (joined === 'gh api /user/memberships/orgs?state=active') {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify(orgInviteAccepted ? [{ organization: { login: 'acme-org' }, role: 'member', state: 'active' }] : []),
          stderr: '',
          output: '',
        };
      }
      if (joined === 'gh api /user/repository_invitations') {
        return {
          ok: true,
          status: 0,
          stdout: JSON.stringify(
            repoInviteAccepted
              ? []
              : [{ id: 99, repository: { full_name: 'acme-org/team-mgmt', owner: { login: 'acme-org' } }, html_url: 'https://github.com/acme-org/team-mgmt/invitations' }],
          ),
          stderr: '',
          output: '',
        };
      }
      if (joined === 'gh api -X PATCH /user/memberships/orgs/acme-org -f state=active') {
        orgInviteAccepted = true;
        return { ok: true, status: 0, stdout: '{"state":"active"}', stderr: '', output: '{"state":"active"}' };
      }
      if (joined === 'gh api -X PATCH /user/repository_invitations/99') {
        repoInviteAccepted = true;
        return { ok: true, status: 0, stdout: '', stderr: '', output: '' };
      }
      if (joined === 'gh api -i /repos/acme-org/team-mgmt') {
        if (orgInviteAccepted && repoInviteAccepted) {
          return {
            ok: true,
            status: 0,
            stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ full_name: 'acme-org/team-mgmt', private: true, permissions: { pull: true, push: true, admin: false } })}`,
            stderr: '',
            output: '',
          };
        }
        return { ok: false, status: 1, stdout: '', stderr: 'Not Found (HTTP 404)', output: 'Not Found' };
      }
      if (cmd === 'git') {
        const key = args.at(-1);
        if (key === 'user.name' || key === 'user.email') {
          const val = gitConfig.get(key);
          return val ? { ok: true, status: 0, stdout: `${val}\n`, stderr: '', output: val } : { ok: false, status: 1, stdout: '', stderr: '', output: '' };
        }
        const configKey = args.at(-2);
        const configVal = args.at(-1);
        gitConfig.set(configKey, configVal);
        return { ok: true, status: 0, stdout: '', stderr: '', output: '' };
      }
      return { ok: false, status: 1, stdout: '', stderr: `unhandled: ${joined}`, output: joined };
    };

    const res = completeGithubOnboarding(repo, {
      login: true,
      syncGit: true,
      acceptInvites: true,
      repo: 'https://github.com/acme-org/team-mgmt.git',
      runner: mockRunner,
    });

    assert.equal(res.ok, true);
    assert.equal(res.login_triggered, true);
    assert.equal(res.git_credential_configured, true);
    assert.deepEqual(res.git_identity_updated, { user_name: true, user_email: true });
    assert.equal(gitConfig.get('user.name'), 'Jimin Kim');
    assert.equal(gitConfig.get('user.email'), 'jimin@acme.test');
    assert.deepEqual(res.accepted_org_invites, ['acme-org']);
    assert.deepEqual(res.accepted_repo_invites, ['acme-org/team-mgmt']);
    assert.equal(res.status.repo_access.accessible, true);
    assert.equal(res.next_steps.length, 0);
  });

  it('classifies SAML SSO and Org OAuth App restrictions with actionable URLs', () => {
    const repo = resolve(sandboxDir, 'gh-sso-oauth');
    buildStarterFixture(repo);

    const makeRunner = (mode) => (cmd, args) => {
      const joined = `${cmd} ${args.join(' ')}`;
      if (joined === 'gh --version') return { ok: true, status: 0, stdout: 'gh version 2.89.0', stderr: '', output: 'gh version 2.89.0' };
      if (joined === 'git-credential-manager --version') return { ok: false, status: 1, stdout: '', stderr: '', output: '' };
      if (joined === 'gh auth status -h github.com') return { ok: true, status: 0, stdout: 'ok', stderr: '', output: 'ok' };
      if (joined === 'gh api /user') return { ok: true, status: 0, stdout: '{"login":"minjun","id":77}', stderr: '', output: '' };
      if (joined === 'gh api /user/emails') return { ok: true, status: 0, stdout: '[]', stderr: '', output: '' };
      if (joined === 'gh api /user/memberships/orgs?state=pending') return { ok: true, status: 0, stdout: '[]', stderr: '', output: '' };
      if (joined === 'gh api /user/memberships/orgs?state=active') {
        return { ok: true, status: 0, stdout: JSON.stringify([{ organization: { login: 'acme-org' } }]), stderr: '', output: '' };
      }
      if (joined === 'gh api /user/repository_invitations') return { ok: true, status: 0, stdout: '[]', stderr: '', output: '' };
      if (joined === 'gh api -i /repos/acme-org/team-mgmt') {
        if (mode === 'sso') {
          return {
            ok: false,
            status: 1,
            stdout: 'HTTP/2.0 403 Forbidden\nX-GitHub-SSO: required; url=https://github.com/orgs/acme-org/sso?authorization_request=xyz\n\n{"message":"Resource protected by organization SAML enforcement."}',
            stderr: 'gh: Resource protected by organization SAML enforcement.',
            output: '',
          };
        }
        return {
          ok: false,
          status: 1,
          stdout: 'HTTP/2.0 403 Forbidden\n\n{"message":"Although you appear to have the correct authorization credentials, the `acme-org` organization has enabled OAuth App access restrictions."}',
          stderr: 'gh: OAuth App access restrictions',
          output: '',
        };
      }
      return { ok: false, status: 1, stdout: '', stderr: '', output: '' };
    };

    const sso = inspectGithubOnboarding(repo, { repo: 'acme-org/team-mgmt', runner: makeRunner('sso') });
    assert.equal(sso.suggested_git_identity.email, '77+minjun@users.noreply.github.com');
    assert.equal(sso.repo_access.accessible, false);
    assert.equal(sso.repo_access.reason, 'saml-sso-required');
    assert.equal(sso.repo_access.sso_authorize_url, 'https://github.com/orgs/acme-org/sso?authorization_request=xyz');

    const oauth = inspectGithubOnboarding(repo, { repo: 'acme-org/team-mgmt', runner: makeRunner('oauth') });
    assert.equal(oauth.repo_access.accessible, false);
    assert.equal(oauth.repo_access.reason, 'oauth-app-restricted-or-no-access');
    assert.equal(oauth.repo_access.admin_approval_url, 'https://github.com/organizations/acme-org/settings/oauth_application_policy');
  });

  it('refuses --create-gh --visibility public unless allowPublic is explicitly passed', () => {
    const repo = resolve(sandboxDir, 'rehome-private-guard');
    buildStarterFixture(repo);
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'ignore' });
    assert.throws(
      () => rehomeGitRemotes(repo, { createGh: 'acme-org/team-mgmt', visibility: 'public' }),
      /private by default/i,
    );
  });
});
