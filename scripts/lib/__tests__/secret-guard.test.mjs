import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import {
  checkForbiddenSecretPath,
  parseGithubOwnerRepo,
  redactSecretsInText,
  scanPrePushSecrets,
  scanStagedSecrets,
  scanTextForSecrets,
  verifyRemoteRepoPrivacy,
} from '../secret-guard.mjs';
import { captureInboxItem } from '../inbox.mjs';
import { normalizeActivityEvent } from '../activity-events.mjs';

let sandboxDir;

function initGitRepo(dir) {
  mkdirSync(dir, { recursive: true });
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  writeFileSync(resolve(dir, 'README.md'), '# Test\n', 'utf8');
  execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

describe('secret-guard', () => {
  beforeEach(() => {
    sandboxDir = resolve(tmpdir(), `hey-secret-guard-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);
    mkdirSync(sandboxDir, { recursive: true });
  });

  afterEach(() => {
    if (sandboxDir) rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('blocks forbidden key/credential paths while allowing .env.example and *.pub', () => {
    assert.equal(checkForbiddenSecretPath('id_rsa')?.rule_id, 'SSH_PRIVATE_KEY_FILE');
    assert.equal(checkForbiddenSecretPath('keys/deploy.pem')?.rule_id, 'KEY_OR_CERT_FILE');
    assert.equal(checkForbiddenSecretPath('secrets/gcp-service-account.json')?.rule_id, 'CLOUD_CREDENTIAL_JSON');
    assert.equal(checkForbiddenSecretPath('.env.production')?.rule_id, 'ENV_FILE');
    assert.equal(checkForbiddenSecretPath('.npmrc')?.rule_id, 'NPMRC_FILE');

    assert.equal(checkForbiddenSecretPath('.env.example'), null);
    assert.equal(checkForbiddenSecretPath('keys/id_ed25519.pub'), null);
  });

  it('detects high-confidence secrets with masked previews and avoids common false positives', () => {
    const fakeGh = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    const fakeSlack = `xoxb-1234567890-1234567890123-${'AbCdEfGhIjKlMnOpQrSt'}`;
    const fakeAws = `AKIA${'IOSFODNN7EXAMPLE'}`;
    const fakeEvm = `deployer_private_key = "0x${'a1b2c3d4'.repeat(8)}"`;
    const fakeMnemonic = `seed_phrase: "apple banana cherry delta echo foxtrot golf hotel india juliet kilo lima"`;
    const fakePem = ['-----BEGIN PRIVATE KEY-----', 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC7', '-----END PRIVATE KEY-----'].join('\n');

    const sample = [
      fakeGh,
      fakeSlack,
      fakeAws,
      fakeEvm,
      fakeMnemonic,
      fakePem,
    ].join('\n');

    const hits = scanTextForSecrets(sample, {
      relPath: 'content/notes/note_incident.md',
      policy: { secret_guard: { patterns: [{ id: 'CUSTOM_CODE', regex: 'CUSTOM_SECRET_[0-9]{6}' }] } },
    });
    const ruleIds = new Set(hits.map((h) => h.rule_id));
    assert.ok(ruleIds.has('GITHUB_TOKEN'));
    assert.ok(ruleIds.has('SLACK_TOKEN'));
    assert.ok(ruleIds.has('AWS_ACCESS_KEY_ID'));
    assert.ok(ruleIds.has('EVM_PRIVATE_KEY'));
    assert.ok(ruleIds.has('SEED_MNEMONIC_PHRASE'));
    assert.ok(ruleIds.has('PRIVATE_KEY_BLOCK'));
    for (const h of hits) {
      assert.ok(!h.masked_preview.includes('a1B2c3D4e5a1B2c3D4e5'));
    }

    // False positives check: data URI, .env.example placeholder PEM, unlabeled 0x hash, allowlisted line
    const safeText = [
      'src:url(data:font/ttf;base64,AAEAAAAVAQAABABQR0RFRld+AKIAIOSFODNN7EXAMPLE==)',
      'GOOGLE_SERVICE_ACCOUNT_JSON={"type":"service_account","private_key":"-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----"}',
      `tx_hash: 0x${'deadbeef'.repeat(8)}`,
      `audited_key: ${fakeAws} # hey-secret:allow`,
    ].join('\n');
    assert.equal(scanTextForSecrets(safeText, { relPath: 'content/notes/note_safe.md' }).length, 0);
  });

  it('scrubs secrets before writing inbox items or normalizing activity events', () => {
    const repo = resolve(sandboxDir, 'mgmt');
    mkdirSync(resolve(repo, 'workspace', 'lead', 'inbox', 'open'), { recursive: true });
    const fakeSlack = `xoxb-1234567890-1234567890123-${'AbCdEfGhIjKlMnOpQrSt'}`;
    const fakeEvm = `0x${'f0e1d2c3'.repeat(8)}`;

    const { item, path } = captureInboxItem({
      repoRoot: repo,
      workspace: 'lead',
      title: `Key check ${fakeSlack}`,
      body: `private_key=${fakeEvm}`,
    });
    assert.ok(!item.title.includes(fakeSlack));
    assert.ok(!item.body.includes(fakeEvm));
    assert.match(item.title, /\[REDACTED:SLACK_TOKEN\]/);
    assert.match(item.body, /\[REDACTED:EVM_PRIVATE_KEY\]/);
    assert.deepEqual(item.metadata.x_redacted_secrets, ['SLACK_TOKEN', 'EVM_PRIVATE_KEY']);
    const onDisk = readFileSync(path, 'utf8');
    assert.ok(!onDisk.includes(fakeSlack));
    assert.ok(!onDisk.includes(fakeEvm));

    const event = normalizeActivityEvent({
      source: 'slack',
      object_type: 'message',
      object_id: 'm1',
      object_title: `Msg with ${fakeSlack}`,
      object_url: 'https://slack.com/x',
      actor: 'lead',
      workspace_owner: 'lead',
      changed_at: '2026-12-07T01:00:00Z',
      native_change_id: 'c1',
      summary: `Summary with private_key=${fakeEvm}`,
    });
    assert.ok(!event.object_title.includes(fakeSlack));
    assert.ok(!event.summary.includes(fakeEvm));
  });

  it('blocks staged secrets and unpushed commits + unexpected public GitHub remotes', async () => {
    const repo = resolve(sandboxDir, 'git-repo');
    initGitRepo(repo);
    const fakeGh = `ghp_${'a1B2c3D4e5'.repeat(4)}`;
    writeFileSync(resolve(repo, 'notes.md'), `token=${fakeGh}\n`, 'utf8');
    execFileSync('git', ['add', 'notes.md'], { cwd: repo, stdio: 'ignore' });

    const staged = scanStagedSecrets(repo);
    assert.equal(staged.ok, false);
    assert.equal(staged.findings[0].rule_id, 'GITHUB_TOKEN');

    execFileSync('git', ['commit', '-m', 'add secret'], { cwd: repo, stdio: 'ignore' });
    const headOid = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
    const zeroOid = '0'.repeat(40);

    const prePush = await scanPrePushSecrets(repo, {
      stdinText: `refs/heads/main ${headOid} refs/heads/main ${zeroOid}\n`,
      remoteName: 'origin',
      remoteUrl: 'https://github.com/acme/secret-team-mgmt.git',
      fetchImpl: async () => ({ status: 200, json: async () => ({ private: false }) }),
    });
    assert.equal(prePush.ok, false);
    assert.ok(prePush.findings.some((f) => f.rule_id === 'GITHUB_TOKEN'));
    assert.equal(prePush.privacy.ok, false);
    assert.equal(prePush.privacy.visibility, 'public');

    const privateCheck = await verifyRemoteRepoPrivacy(repo, {
      remoteUrl: 'git@github.com-team:acme/private-mgmt.git',
      fetchImpl: async () => ({ status: 404 }),
    });
    assert.equal(privateCheck.ok, true);
    assert.equal(parseGithubOwnerRepo('git@github.com-team:acme/private-mgmt.git')?.full_name, 'acme/private-mgmt');

    const templateCheck = await verifyRemoteRepoPrivacy(repo, {
      remoteUrl: 'git@github.com:jyterencekim/hey-mgmt.git',
      fetchImpl: async () => ({ status: 200, json: async () => ({ private: false }) }),
    });
    assert.equal(templateCheck.ok, true);
    assert.equal(templateCheck.reason, 'canonical-public-template');
  });

  it('blocks workspace/<member>/local/ undisclosed enclave files from being staged', () => {
    const repo = resolve(sandboxDir, 'local-enclave-repo');
    initGitRepo(repo);
    mkdirSync(resolve(repo, 'workspace', 'alice', 'local'), { recursive: true });
    writeFileSync(resolve(repo, 'workspace', 'alice', 'local', 'notes.md'), 'private draft\n', 'utf8');
    execFileSync('git', ['add', '-f', 'workspace/alice/local/notes.md'], { cwd: repo, stdio: 'ignore' });

    const staged = scanStagedSecrets(repo);
    assert.equal(staged.ok, false);
    assert.equal(staged.findings[0].rule_id, 'LOCAL_PRIVATE_ENCLAVE');
  });
});
