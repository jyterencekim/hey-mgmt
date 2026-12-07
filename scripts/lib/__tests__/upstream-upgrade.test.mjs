import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import {
  isEngineManagedPath,
  mergeGitignoreContent,
  mergePackageJsonContent,
  syncUpstreamEngine,
} from '../upstream-upgrade.mjs';

let sandboxDir;

function write(filePath, content) {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGit(cwd, name = 'Tester', email = 'tester@example.com') {
  git(cwd, ['init', '-b', 'main']);
  git(cwd, ['config', 'user.name', name]);
  git(cwd, ['config', 'user.email', email]);
}

describe('upstream-upgrade', () => {
  beforeEach(() => {
    sandboxDir = resolve(tmpdir(), `upstream-upg-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(sandboxDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('classifies engine-managed vs team-owned/derived paths accurately', () => {
    assert.equal(isEngineManagedPath('scripts/hey.mjs'), true);
    assert.equal(isEngineManagedPath('skills/where-am-i/SKILL.md'), true);
    assert.equal(isEngineManagedPath('.agents/skills/desk-bootstrap/SKILL.md'), true);
    assert.equal(isEngineManagedPath('.claude/skills/desk-bootstrap'), true);
    assert.equal(isEngineManagedPath('.githooks/pre-commit'), true);
    assert.equal(isEngineManagedPath('AGENTS.md'), true);
    assert.equal(isEngineManagedPath('GEMINI.md'), true);
    assert.equal(isEngineManagedPath('.env.example'), true);
    assert.equal(isEngineManagedPath('workspace/fisher/external-activity-runtime/lib/config.mjs'), true);

    assert.equal(isEngineManagedPath('content/tasks/2026/11/task_foo.md'), false);
    assert.equal(isEngineManagedPath('content/vocab/members.yml'), false);
    assert.equal(isEngineManagedPath('workspace/min/profile.md'), false);
    assert.equal(isEngineManagedPath('workspace/fisher/config/external-activity.yml'), false);
    assert.equal(isEngineManagedPath('workspace/fisher/knowledge/2026-12.jsonl'), false);
    assert.equal(isEngineManagedPath('workspace/fisher/profile.md'), false);
    assert.equal(isEngineManagedPath('docs/references/external-spec.md'), false);
    assert.equal(isEngineManagedPath('README.md'), false);
    assert.equal(isEngineManagedPath('SOUL.md'), false);
    assert.equal(isEngineManagedPath('.env'), false);
    assert.equal(isEngineManagedPath('node_modules'), false);
    assert.equal(isEngineManagedPath('apps/board/node_modules'), false);
    assert.equal(isEngineManagedPath('index/manifest.jsonl'), false);
    assert.equal(isEngineManagedPath('.hey/catalog.sqlite'), false);
  });

  it('merges .gitignore and package.json preserving team customizations', () => {
    const mergedIgnore = mergeGitignoreContent('node_modules/\ncustom-secrets/\n', 'node_modules\n.hey/\n');
    assert.match(mergedIgnore, /^node_modules/m);
    assert.match(mergedIgnore, /custom-secrets\//);
    assert.equal(mergedIgnore.includes('node_modules/'), false);

    const mergedPkg = JSON.parse(
      mergePackageJsonContent(
        JSON.stringify({ name: 'jpyc-tf-mgmt', version: '1.1.0', dependencies: { yaml: '^2.7.0', 'team-pkg': '^1.0.0' } }),
        JSON.stringify({ name: 'hey-mgmt', version: '1.2.0', skillsVersion: '1.4.0', dependencies: { yaml: '^2.7.1' } }),
      ),
    );
    assert.equal(mergedPkg.name, 'jpyc-tf-mgmt');
    assert.equal(mergedPkg.version, '1.2.0');
    assert.equal(mergedPkg.skillsVersion, '1.4.0');
    assert.equal(mergedPkg.dependencies.yaml, '^2.7.1');
    assert.equal(mergedPkg.dependencies['team-pkg'], '^1.0.0');
  });

  it('syncs engine additions, updates, and deletions from diverged upstream without touching team content', () => {
    const upstreamRepo = resolve(sandboxDir, 'upstream-hey-mgmt');
    const teamRepo = resolve(sandboxDir, 'jpyc-team-mgmt');

    // 1. Create initial upstream repo
    write(resolve(upstreamRepo, '.gitignore'), 'node_modules/\n.env\n.hey/\n');
    write(resolve(upstreamRepo, 'package.json'), JSON.stringify({ name: 'hey-mgmt', version: '1.1.0', skillsVersion: '1.3.0', type: 'module' }, null, 2) + '\n');
    write(resolve(upstreamRepo, 'AGENTS.md'), '# AGENTS v1\n');
    write(resolve(upstreamRepo, 'README.md'), '# Upstream README\n');
    write(resolve(upstreamRepo, 'SOUL.md'), '# Upstream SOUL\n');
    write(resolve(upstreamRepo, 'scripts/old-helper.mjs'), 'export const old = true;\n');
    write(resolve(upstreamRepo, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: lead\n  - name: team\n    role: shared\n');
    write(resolve(upstreamRepo, 'content/vocab/areas.yml'), 'areas:\n  - name: Team\n    description: Team\n');
    write(resolve(upstreamRepo, 'content/vocab/repos.yml'), 'orgs: []\nrepos: []\nsituations: []\n');
    write(resolve(upstreamRepo, 'content/vocab/tags.yml'), 'tags: []\n');
    write(resolve(upstreamRepo, 'content/vocab/entities.yml'), 'entities: []\n');
    write(resolve(upstreamRepo, 'content/policies/governance.yml'), 'version: 1\nsources_policy:\n  decision:\n    min_refs: 2\nx_team_setup:\n  initialized_by: min\n  template_version: 1.1.0\n');
    write(resolve(upstreamRepo, 'workspace/alice/profile.md'), '# Alice\n');
    write(resolve(upstreamRepo, 'workspace/fisher/config/external-activity.yml'), 'collector:\n  channels: []\n');
    initGit(upstreamRepo);
    git(upstreamRepo, ['add', '.']);
    git(upstreamRepo, ['commit', '-m', 'Initial template v1.1.0']);

    // 2. Clone into teamRepo and diverge heavily (prune alice, add custom content & docs)
    execFileSync('git', ['clone', upstreamRepo, teamRepo], { stdio: 'ignore' });
    git(teamRepo, ['config', 'user.name', 'Min']);
    git(teamRepo, ['config', 'user.email', 'min@example.com']);
    git(teamRepo, ['remote', 'rename', 'origin', 'upstream']);
    git(teamRepo, ['config', 'remote.upstream.pushurl', 'DISABLED']);

    rmSync(resolve(teamRepo, 'workspace/alice'), { recursive: true, force: true });
    write(resolve(teamRepo, '.gitignore'), 'node_modules/\n.env\n.hey/\nteam-private/\n');
    write(resolve(teamRepo, 'package.json'), JSON.stringify({ name: 'jpyc-tf-mgmt', version: '1.1.0', skillsVersion: '1.3.0', type: 'module' }, null, 2) + '\n');
    write(resolve(teamRepo, 'README.md'), '# JPYC TF Custom README\n');
    write(resolve(teamRepo, 'SOUL.md'), '# JPYC TF Custom SOUL\n');
    write(resolve(teamRepo, 'content/vocab/members.yml'), 'members:\n  - name: min\n    role: lead\n  - name: team\n    role: shared\n');
    write(resolve(teamRepo, 'content/tasks/2026/12/task_jpyc-launch.md'), '---\nid: task_jpyc-launch\ntype: task\ntitle: Launch JPYC\ncreated_at: "2026-12-01"\nupdated_at: "2026-12-01"\nstatus: ready\nowner: min\narea: Team\npriority: do\niteration: 2026-W49\ndefinition_of_done:\n  - Ship JPYC\n---\n\n## Steps\nShip.\n');
    write(resolve(teamRepo, 'workspace/min/profile.md'), '# Min\n');
    write(resolve(teamRepo, 'workspace/fisher/config/external-activity.yml'), 'collector:\n  channels: [C999]\n');
    write(resolve(teamRepo, 'docs/references/jpyc-whitepaper.md'), '# Whitepaper\n');
    git(teamRepo, ['add', '-A']);
    git(teamRepo, ['commit', '-m', 'Team 6-month divergence']);

    // 3. Advance upstreamRepo: bump version, update AGENTS.md + .gitignore, add new script, delete old-helper.mjs, AND change upstream alice/content
    write(resolve(upstreamRepo, '.gitignore'), 'node_modules\n.env\n.hey/\n');
    write(resolve(upstreamRepo, 'package.json'), JSON.stringify({ name: 'hey-mgmt', version: '1.2.0', skillsVersion: '1.4.0', type: 'module' }, null, 2) + '\n');
    write(resolve(upstreamRepo, 'AGENTS.md'), '# AGENTS v2 (lean)\n');
    write(resolve(upstreamRepo, 'README.md'), '# Upstream README v2\n');
    write(resolve(upstreamRepo, 'scripts/new-engine.mjs'), 'export const upgraded = true;\n');
    rmSync(resolve(upstreamRepo, 'scripts/old-helper.mjs'));
    write(resolve(upstreamRepo, 'content/vocab/members.yml'), 'members:\n  - name: bob\n    role: engineer\n');
    git(upstreamRepo, ['add', '-A']);
    git(upstreamRepo, ['commit', '-m', 'Upstream v1.2.0']);

    // Dry-run check first
    const dry = syncUpstreamEngine(teamRepo, { fetch: true, dryRun: true, rebuild: false });
    assert.equal(dry.ok, true);
    assert.equal(dry.dry_run, true);
    assert.deepEqual(dry.changes.added, ['scripts/new-engine.mjs']);
    assert.deepEqual(dry.changes.deleted, ['scripts/old-helper.mjs']);
    assert.ok(dry.changes.modified.includes('AGENTS.md'));
    assert.ok(dry.changes.modified.includes('package.json'));
    assert.equal(existsSync(resolve(teamRepo, 'scripts/new-engine.mjs')), false);

    // Dirty engine file blocks upgrade loudly
    write(resolve(teamRepo, 'AGENTS.md'), '# local dirty edit\n');
    assert.throws(() => syncUpstreamEngine(teamRepo, { fetch: false, rebuild: false }), /engine-managed files/);
    git(teamRepo, ['checkout', '--', 'AGENTS.md']);

    // Dirty team content file is allowed during engine upgrade
    write(resolve(teamRepo, 'workspace/min/notes.md'), '# dirty note\n');
    const applied = syncUpstreamEngine(teamRepo, { fetch: false, rebuild: true });
    assert.equal(applied.ok, true);
    assert.equal(applied.validation.errors, 0);

    // Verify engine updates applied & team data untouched
    assert.equal(readFileSync(resolve(teamRepo, 'AGENTS.md'), 'utf8'), '# AGENTS v2 (lean)\n');
    assert.equal(existsSync(resolve(teamRepo, 'scripts/new-engine.mjs')), true);
    assert.equal(existsSync(resolve(teamRepo, 'scripts/old-helper.mjs')), false);
    assert.equal(readFileSync(resolve(teamRepo, 'README.md'), 'utf8'), '# JPYC TF Custom README\n');
    assert.equal(readFileSync(resolve(teamRepo, 'SOUL.md'), 'utf8'), '# JPYC TF Custom SOUL\n');
    assert.equal(existsSync(resolve(teamRepo, 'workspace/alice')), false);
    assert.equal(existsSync(resolve(teamRepo, 'content/tasks/2026/12/task_jpyc-launch.md')), true);
    assert.match(readFileSync(resolve(teamRepo, 'workspace/fisher/config/external-activity.yml'), 'utf8'), /C999/);
    assert.equal(readFileSync(resolve(teamRepo, 'docs/references/jpyc-whitepaper.md'), 'utf8'), '# Whitepaper\n');
    assert.match(readFileSync(resolve(teamRepo, '.gitignore'), 'utf8'), /team-private\//);
    const pkgAfter = JSON.parse(readFileSync(resolve(teamRepo, 'package.json'), 'utf8'));
    assert.equal(pkgAfter.name, 'jpyc-tf-mgmt');
    assert.equal(pkgAfter.version, '1.2.0');
    assert.equal(pkgAfter.skillsVersion, '1.4.0');

    const govAfter = parseYaml(readFileSync(resolve(teamRepo, 'content/policies/governance.yml'), 'utf8'));
    assert.equal(govAfter.x_team_setup.template_version, '1.2.0');
    assert.equal(govAfter.x_team_setup.skills_version, '1.4.0');
    assert.ok(govAfter.x_team_setup.last_upgraded_commit);
  });

  it('migrates .claude/skills directory to ../skills symlink, removes .claude/hooks, and preserves team custom skills', () => {
    const up = resolve(sandboxDir, 'up-skills');
    const team = resolve(sandboxDir, 'team-skills');
    mkdirSync(up, { recursive: true });
    mkdirSync(team, { recursive: true });

    // 1. Seed initial upstream with legacy .claude/hooks and .claude/skills/<slug>
    write(resolve(up, 'package.json'), JSON.stringify({ name: 'hey-mgmt', version: '1.0.0', skillsVersion: '1.0.0' }, null, 2));
    write(resolve(up, '.gitignore'), 'node_modules\n.hey/\n');
    write(resolve(up, 'AGENTS.md'), '# AGENTS v1\n');
    write(resolve(up, 'GEMINI.md'), '# GEMINI v1\n@AGENTS.md\n');
    write(resolve(up, 'content/vocab/members.yml'), 'members:\n  - name: alice\n    role: lead\n  - name: team\n    role: shared\n');
    write(resolve(up, 'content/vocab/areas.yml'), 'areas:\n  - name: Team\n');
    write(resolve(up, '.claude/hooks/old-hook.sh'), '#!/usr/bin/env bash\nexit 0\n');
    write(resolve(up, '.agents/skills/where-am-i/SKILL.md'), '---\nname: where-am-i\ndescription: v1\nowner: team\n---\n');
    write(resolve(up, '.claude/skills/where-am-i/SKILL.md'), '---\nname: where-am-i\ndescription: v1\nowner: team\n---\n');

    initGit(up, 'Upstream', 'up@example.com');
    git(up, ['add', '-A']);
    git(up, ['commit', '-m', 'v1']);

    execFileSync('git', ['clone', up, team], { stdio: 'ignore' });
    git(team, ['config', 'user.name', 'Min']);
    git(team, ['config', 'user.email', 'min@example.com']);
    git(team, ['remote', 'rename', 'origin', 'upstream']);

    // Team adds a custom owned skill under skills/team-custom/
    write(resolve(team, 'skills/team-custom/SKILL.md'), '---\nname: team-custom\ndescription: Custom team skill.\nowner: min\napplies_to: [team-repo]\n---\n');
    execFileSync('ln', ['-s', '../../skills/team-custom', resolve(team, '.agents/skills/team-custom')]);
    git(team, ['add', '-A']);
    git(team, ['commit', '-m', 'Add team custom skill']);

    // 2. Upstream migrates to canonical skills/ + .claude/skills -> ../skills symlink and removes .claude/hooks
    rmSync(resolve(up, '.claude/hooks'), { recursive: true, force: true });
    rmSync(resolve(up, '.claude/skills'), { recursive: true, force: true });
    rmSync(resolve(up, '.agents/skills/where-am-i'), { recursive: true, force: true });
    write(resolve(up, 'package.json'), JSON.stringify({ name: 'hey-mgmt', version: '1.3.0', skillsVersion: '2.0.0' }, null, 2));
    write(resolve(up, 'skills/where-am-i/SKILL.md'), '---\nname: where-am-i\ndescription: v2\nowner: team\napplies_to: [hey-mgmt]\n---\n');
    execFileSync('ln', ['-s', '../../skills/where-am-i', resolve(up, '.agents/skills/where-am-i')]);
    execFileSync('ln', ['-s', '../skills', resolve(up, '.claude/skills')]);
    git(up, ['add', '-A']);
    git(up, ['commit', '-m', 'Consolidate skills']);

    const res = syncUpstreamEngine(team, { fetch: true, rebuild: false });
    assert.equal(res.ok, true);
    assert.equal(existsSync(resolve(team, '.claude/hooks/old-hook.sh')), false);
    assert.equal(existsSync(resolve(team, 'skills/where-am-i/SKILL.md')), true);
    assert.equal(existsSync(resolve(team, '.claude/skills/where-am-i/SKILL.md')), true);
    // Team custom skill is preserved untouched
    assert.equal(existsSync(resolve(team, 'skills/team-custom/SKILL.md')), true);
    assert.equal(existsSync(resolve(team, '.claude/skills/team-custom/SKILL.md')), true);
  });
});
