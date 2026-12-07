import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';

const REAL_MGMT_DIR = resolve(import.meta.dirname, '..', '..', '..');
const REAL_HEY = resolve(REAL_MGMT_DIR, 'hey');
const REAL_SYNC = resolve(REAL_MGMT_DIR, 'scripts', 'mgmt-sync.sh');

const tempDirs = [];

function makeTempDir(prefix) {
  const dir = resolve(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(dir, { recursive: true });
  tempDirs.push(dir);
  return dir;
}

function writeFile(path, content, mode) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
  if (mode) chmodSync(path, mode);
}

function run(cmd, args, { cwd = REAL_MGMT_DIR, env = {} } = {}) {
  return execFileSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function runExpectFail(cmd, args, { cwd = REAL_MGMT_DIR, env = {} } = {}) {
  try {
    execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    assert.fail(`Expected command to fail: ${cmd} ${args.join(' ')}`);
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: String(err.stdout ?? ''),
      stderr: String(err.stderr ?? ''),
    };
  }
}

function setupMockMgmtRemote() {
  const root = makeTempDir('mgmt-sync-test');
  const bare = resolve(root, 'origin.git');
  const seed = resolve(root, 'seed');
  const clone = resolve(root, 'mgmt');
  const peer = resolve(root, 'peer');

  run('git', ['init', '--bare', '-b', 'main', bare], { cwd: root });
  run('git', ['clone', bare, seed], { cwd: root });
  run('git', ['config', 'user.name', 'Test User'], { cwd: seed });
  run('git', ['config', 'user.email', 'test@example.com'], { cwd: seed });

  writeFile(resolve(seed, 'content', 'notes', 'base.md'), '# Base\n');
  writeFile(resolve(seed, 'workspace', 'alice', 'logs', '2026-12-04.md'), '# Log\n');
  writeFile(
    resolve(seed, '.agents', 'skills', 'demo-skill', 'SKILL.md'),
    `---\nname: demo-skill\ndescription: Demo skill for testing\napplies_to: [hey-mgmt, testing]\n---\n\n# Demo\n`,
  );
  writeFile(
    resolve(seed, 'hey'),
    `#!/usr/bin/env bash\nset -euo pipefail\necho "MOCK_HEY:$HEY_REPO_ROOT:$*"\n`,
    0o755,
  );
  writeFile(resolve(seed, '.gitignore'), '.env\n');

  run('git', ['add', '.'], { cwd: seed });
  run('git', ['commit', '-m', 'init'], { cwd: seed });
  run('git', ['push', '-u', 'origin', 'main'], { cwd: seed });

  run('git', ['clone', bare, clone], { cwd: root });
  run('git', ['config', 'user.name', 'Alice'], { cwd: clone });
  run('git', ['config', 'user.email', 'alice@example.com'], { cwd: clone });
  writeFile(
    resolve(clone, '.env'),
    'SLACK_BOT_TOKEN=xoxb-do-not-leak\nMEMBER=alice\nLANGUAGE=ko\n',
  );

  run('git', ['clone', bare, peer], { cwd: root });
  run('git', ['config', 'user.name', 'Peer'], { cwd: peer });
  run('git', ['config', 'user.email', 'peer@example.com'], { cwd: peer });

  return { root, bare, clone, peer };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('hey wrapper cross-cwd', () => {
  it('resolves HEY_REPO_ROOT to hey-mgmt when invoked from tmpdir', () => {
    const ext = makeTempDir('ext-cwd');
    const out = run(REAL_HEY, ['stats'], { cwd: ext });
    assert.match(out, /artifacts|total/i);
  });

  it('respects an explicit HEY_REPO_ROOT override', () => {
    const ext = makeTempDir('ext-override');
    const fakeMgmt = makeTempDir('fake-mgmt');
    writeFile(
      resolve(fakeMgmt, 'index', 'manifest.jsonl'),
      JSON.stringify({ id: 'note_only-one', type: 'note', title: 'Only One', status: 'active' }) + '\n',
    );
    const out = run(REAL_HEY, ['stats'], {
      cwd: ext,
      env: { HEY_REPO_ROOT: fakeMgmt },
    });
    assert.match(out, /1/);
  });
});

describe('scripts/mgmt-sync.sh', () => {
  it('status --json reports state without leaking .env secrets', () => {
    const { clone } = setupMockMgmtRemote();
    const ext = makeTempDir('ext-status');
    const out = run(REAL_SYNC, ['status', '--json'], {
      cwd: ext,
      env: { MGMT_DIR: clone },
    });
    assert.doesNotMatch(out, /xoxb-do-not-leak/);
    const parsed = JSON.parse(out);
    assert.equal(parsed.branch, 'main');
    assert.equal(parsed.member, 'alice');
    assert.equal(parsed.language, 'ko');
    assert.equal(parsed.skills_count, 1);
  });

  it('pull --force pulls remote commits while preserving dirty files and unrelated stashes', () => {
    const { clone, peer } = setupMockMgmtRemote();

    writeFile(resolve(clone, 'content', 'notes', 'base.md'), '# Stashed change\n');
    run('git', ['stash', 'push', '-m', 'user-unrelated-stash'], { cwd: clone });
    const stashBefore = run('git', ['rev-parse', 'refs/stash'], { cwd: clone }).trim();

    writeFile(resolve(clone, 'content', 'notes', 'base.md'), '# Local dirty\n');

    writeFile(resolve(peer, 'content', 'notes', 'peer.md'), '# From peer\n');
    run('git', ['add', 'content/notes/peer.md'], { cwd: peer });
    run('git', ['commit', '-m', 'peer note'], { cwd: peer });
    run('git', ['push', 'origin', 'main'], { cwd: peer });

    const out = run(REAL_SYNC, ['pull', '--force', '--no-index'], {
      cwd: makeTempDir('ext-pull'),
      env: { MGMT_DIR: clone },
    });
    assert.match(out, /updated/i);
    assert.equal(existsSync(resolve(clone, 'content', 'notes', 'peer.md')), true);
    assert.equal(readFileSync(resolve(clone, 'content', 'notes', 'base.md'), 'utf8'), '# Local dirty\n');
    const stashAfter = run('git', ['rev-parse', 'refs/stash'], { cwd: clone }).trim();
    assert.equal(stashAfter, stashBefore);
  });

  it('push commits ONLY --paths, rejects out-of-scope paths, rebases over peer commits, and pushes', () => {
    const { clone, peer } = setupMockMgmtRemote();

    writeFile(resolve(clone, 'README.md'), '# Outside\n');
    const rejected = runExpectFail(
      REAL_SYNC,
      ['push', '--message', 'bad', '--paths', 'README.md'],
      { cwd: clone, env: { MGMT_DIR: clone } },
    );
    assert.match(rejected.stderr, /outside content\/ and workspace\//i);

    writeFile(resolve(clone, 'content', 'notes', 'base.md'), '# Unrelated dirty\n');
    writeFile(resolve(clone, 'workspace', 'alice', 'logs', '2026-12-04.md'), '# Log\n- 15:00 — test\n');

    writeFile(resolve(peer, 'content', 'notes', 'concurrent.md'), '# Concurrent\n');
    run('git', ['add', 'content/notes/concurrent.md'], { cwd: peer });
    run('git', ['commit', '-m', 'concurrent peer'], { cwd: peer });
    run('git', ['push', 'origin', 'main'], { cwd: peer });

    const out = run(
      REAL_SYNC,
      ['push', '--message', 'alice log', '--paths', 'workspace/alice/logs/2026-12-04.md'],
      { cwd: makeTempDir('ext-push'), env: { MGMT_DIR: clone } },
    );
    assert.match(out, /pushed .* to origin\/main/);

    const status = run('git', ['status', '--porcelain'], { cwd: clone });
    assert.match(status, /M content\/notes\/base\.md/);
    assert.doesNotMatch(status, /2026-12-04\.md/);

    run('git', ['pull', '--rebase', 'origin', 'main'], { cwd: peer });
    assert.match(
      readFileSync(resolve(peer, 'workspace', 'alice', 'logs', '2026-12-04.md'), 'utf8'),
      /15:00 — test/,
    );
  });

  it('push aborts rebase cleanly on merge conflict without corrupting state', () => {
    const { clone, peer } = setupMockMgmtRemote();

    writeFile(resolve(peer, 'content', 'notes', 'base.md'), '# Peer edit\n');
    run('git', ['add', 'content/notes/base.md'], { cwd: peer });
    run('git', ['commit', '-m', 'peer edit'], { cwd: peer });
    run('git', ['push', 'origin', 'main'], { cwd: peer });

    writeFile(resolve(clone, 'content', 'notes', 'base.md'), '# Conflicting local edit\n');

    const failed = runExpectFail(
      REAL_SYNC,
      ['push', '--message', 'conflict edit', '--paths', 'content/notes/base.md'],
      { cwd: clone, env: { MGMT_DIR: clone } },
    );
    assert.match(failed.stderr, /conflict aborted/i);
    assert.equal(existsSync(resolve(clone, '.git', 'rebase-merge')), false);
    assert.equal(existsSync(resolve(clone, '.git', 'rebase-apply')), false);
  });

  it('run --no-pull executes hey from external CWD and skills --json lists .agents/skills fallback', () => {
    const { clone } = setupMockMgmtRemote();
    const ext = makeTempDir('ext-run');

    const runOut = run(REAL_SYNC, ['run', '--no-pull', 'search', 'foo'], {
      cwd: ext,
      env: { MGMT_DIR: clone },
    });
    assert.match(runOut, new RegExp(`MOCK_HEY:.*:search foo`));

    const skillsJson = run(REAL_SYNC, ['skills', '--json'], {
      cwd: ext,
      env: { MGMT_DIR: clone },
    });
    const parsed = JSON.parse(skillsJson);
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, 'demo-skill');
    assert.deepEqual(parsed[0].applies_to, ['hey-mgmt', 'testing']);
    assert.match(parsed[0].path, /\.agents\/skills\/demo-skill\/SKILL\.md$/);
  });

  it('supports local-only pull/push without origin and renders cross-repo prompt JSON', () => {
    const root = makeTempDir('mgmt-sync-local');
    const mgmt = resolve(root, 'local-mgmt');
    run('git', ['init', '-b', 'main', mgmt], { cwd: root });
    run('git', ['config', 'user.name', 'Alice'], { cwd: mgmt });
    run('git', ['config', 'user.email', 'alice@example.com'], { cwd: mgmt });
    writeFile(resolve(mgmt, 'content', 'notes', 'base.md'), '# Base\n');
    writeFile(resolve(mgmt, 'hey'), `#!/usr/bin/env bash\nexit 0\n`, 0o755);
    run('git', ['add', '.'], { cwd: mgmt });
    run('git', ['commit', '-m', 'init'], { cwd: mgmt });

    const statusOut = JSON.parse(run(REAL_SYNC, ['status', '--json'], { cwd: root, env: { MGMT_DIR: mgmt } }));
    assert.equal(statusOut.has_origin, false);

    const pullOut = run(REAL_SYNC, ['pull'], { cwd: root, env: { MGMT_DIR: mgmt } });
    assert.match(pullOut, /local-only/i);

    writeFile(resolve(mgmt, 'content', 'notes', 'local-note.md'), '# Local\n');
    const pushOut = run(
      REAL_SYNC,
      ['push', '--message', 'local note', '--paths', 'content/notes/local-note.md'],
      { cwd: root, env: { MGMT_DIR: mgmt } },
    );
    assert.match(pushOut, /committed .* locally/i);

    const promptJson = JSON.parse(
      run(REAL_SYNC, ['prompt', '--repo-url', 'git@github.com:acme/team-mgmt.git', '--json'], {
        cwd: root,
        env: { MGMT_DIR: mgmt },
      }),
    );
    assert.equal(promptJson.doc_ref, 'https://github.com/acme/team-mgmt/blob/main/docs/CROSS_REPO_BRIDGE.md');
    assert.match(promptJson.ko, /https:\/\/github\.com\/acme\/team-mgmt\/blob\/main\/docs\/CROSS_REPO_BRIDGE\.md/);
    assert.match(promptJson.en, /https:\/\/github\.com\/acme\/team-mgmt\/blob\/main\/docs\/CROSS_REPO_BRIDGE\.md/);
  });
});
