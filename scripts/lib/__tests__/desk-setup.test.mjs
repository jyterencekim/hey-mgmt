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
  configureGlobalAgentLinks,
  inspectGitRemotes,
  inspectGlobalAgentLinks,
  inspectSetupStatus,
  isUpstreamTemplateRemote,
  parseEnvFile,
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
      'MEMBER=alice',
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
      '  - name: alice',
      '    role: lead',
      '    interaction_preference: balanced',
      '  - name: bob',
      '    role: engineer',
      '    interaction_preference: balanced',
      '  - name: guest',
      '    role: external-advisor',
      '  - name: team',
      '    role: shared',
      '  - name: fisher',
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
    'sources:\n  slack:\n    enabled: false\napproval:\n  artifact_owner_fallback: alice\nlogging:\n  fallback_workspace: alice\n',
  );
  writeFile(
    resolve(root, 'content', 'policies', 'meeting-ingestion.yml'),
    'defaults:\n  default_owner: alice\nmembers:\n  alice:\n    gmail_addresses: [alice@example.com]\n  bob:\n    gmail_addresses: [bob@example.com]\n',
  );
  writeFile(
    resolve(root, 'workspace', 'fisher', 'config', 'external-activity.yml'),
    'collector:\n  dm_allowlist: [alice, bob]\napproval:\n  default_approver: alice\nmembers:\n  alice:\n    slack_user_id: ""\n  bob:\n    slack_user_id: ""\n',
  );
  writeFile(resolve(root, 'workspace', 'alice', 'profile.md'), '# Alice\n');
  writeFile(resolve(root, 'workspace', 'bob', 'profile.md'), '# Bob\n');
  writeFile(
    resolve(root, 'content', 'goals', 'goal_team-os.md'),
    `---\nid: goal_team-os\ntype: goal\ntitle: Adopt Team OS\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: alice\narea: Team\n---\n\n## Outcome\nTest.\n`,
  );
  writeFile(
    resolve(root, 'content', 'initiatives', '2026', '11', 'initiative_onboarding.md'),
    `---\nid: initiative_onboarding\ntype: initiative\ntitle: Onboarding\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: alice\narea: Team\nx_initiative_kind: ops\ndefinition_of_done:\n  - Complete onboarding\nrelations:\n  - type: contributes_to\n    target: goal_team-os\n---\n\n## Objective\nTest.\n`,
  );
  writeFile(
    resolve(root, 'content', 'tasks', '2026', '11', 'task_starter-check.md'),
    `---\nid: task_starter-check\ntype: task\ntitle: Starter check\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: ready\nowner: bob\narea: Team\npriority: do\niteration: 2026-W47\ndefinition_of_done:\n  - Verify setup\nrelations:\n  - type: child_of\n    target: initiative_onboarding\n---\n\n## Steps\nVerify.\n`,
  );
  writeFile(
    resolve(root, 'content', 'decisions', 'decision_starter-adr.md'),
    `---\nid: decision_starter-adr\ntype: decision\ntitle: Starter ADR\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\ndecision_status: accepted\nowners:\n  - alice\nwatchers:\n  - bob\narea: Core\nsources:\n  - kind: doc\n    ref: README.md\n    title: README\n  - kind: doc\n    ref: ARCHITECTURE.md\n    title: Architecture\n---\n\n## Context\nStarter.\n`,
  );
  writeFile(
    resolve(root, 'content', 'playbooks', 'playbook_starter-guide.md'),
    `---\nid: playbook_starter-guide\ntype: playbook\ntitle: Starter Guide\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nplaybook_version: "1.0.0"\nstatus: active\nowner: alice\narea: Team\n---\n\n## Steps\nGuide.\n`,
  );
  writeFile(
    resolve(root, 'content', 'notes', '2026', '11', 'note_starter-note.md'),
    `---\nid: note_starter-note\ntype: note\ntitle: Starter Note\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstatus: active\nowner: bob\narea: Team\n---\n\n## Summary\nNote.\n`,
  );
  writeFile(
    resolve(root, 'content', 'meetings', '2026', '11', 'meeting_starter-sync.md'),
    `---\nid: meeting_starter-sync\ntype: meeting\ntitle: Starter Sync\ncreated_at: '2026-11-05'\nupdated_at: '2026-11-05'\nstart_at: '2026-11-05T10:00:00Z'\nend_at: '2026-11-05T11:00:00Z'\nstatus: active\nowner: alice\nattendees:\n  - alice\n  - bob\narea: Team\n---\n\n## Notes\nSync.\n`,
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
    assert.equal(res.validation.errors, 0);
    assert.equal(res.validation.warnings, 0);
    assert.equal(existsSync(resolve(repo, 'workspace', 'alice')), false);
    assert.equal(existsSync(resolve(repo, 'workspace', 'bob')), false);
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

    // Preserve a secret across a join setup
    upsertEnvVariables(resolve(repo, '.env'), { NOTION_TOKEN: 'ntn-keep-me' });
    const joinRes = applySetup(repo, {
      mode: 'join',
      member: 'liam',
      lang: 'en',
      tone: 'terse',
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
      member: 'alice',
      lang: 'ko',
      tone: 'balanced',
      tz: 'Asia/Seoul',
      pruneStarters: true,
      scanSiblings: false,
      runUpgrade: false,
    });

    const teamStamp = readTeamSetupStamp(repo);
    assert.ok(teamStamp);
    assert.equal(teamStamp.initialized_by, 'alice');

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

    // Teammate cloning an already-initialized repo (no local .env, founder named alice) still detects join mode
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
});
