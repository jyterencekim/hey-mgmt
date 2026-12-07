import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parse as parseYaml } from 'yaml';
import {
  checkStaleConnectors,
  configureConnector,
  extractDriveFolderId,
  inspectConnectorsStatus,
  prepareConnectorSecretSlots,
  renderGmailOAuthUrl,
  renderSlackAppManifest,
  testConnector,
} from '../desk-connectors.mjs';
import { parseEnvFile, upsertEnvVariables } from '../desk-setup.mjs';
import { pushAgentActivityEvents } from '../activity-runner.mjs';
import {
  detectGitRemoteAndBranch,
  gitCommitAndPush,
  gitPull,
} from '../../../workspace/fisher/external-activity-runtime/lib/git-sync.mjs';

let tmpRoot;

function write(path, content) {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, content, 'utf8');
}

function setupRepo() {
  tmpRoot = resolve(tmpdir(), `desk-conn-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  write(resolve(tmpRoot, 'content', 'vocab', 'members.yml'), 'members:\n  - name: alice\n    role: lead\n');
  write(resolve(tmpRoot, 'content', 'vocab', 'areas.yml'), 'areas:\n  - name: Core\n');
  write(resolve(tmpRoot, 'content', 'vocab', 'tags.yml'), 'tags: []\n');
  write(resolve(tmpRoot, 'content', 'vocab', 'entities.yml'), 'entities: []\n');
  write(
    resolve(tmpRoot, 'content', 'policies', 'external-activity.yml'),
    'sources:\n  slack:\n    enabled: false\n    channels: []\n  drive:\n    enabled: false\n    shared_drives: []\n  github:\n    enabled: false\n    repos: []\nruntime:\n  state_dir: .hey/external-activity\n',
  );
  write(
    resolve(tmpRoot, 'content', 'policies', 'meeting-ingestion.yml'),
    'defaults:\n  default_owner: alice\ngmail:\n  enabled: false\n  query: from:gemini-notes@google.com\nnotion:\n  enabled: false\n  known_databases: []\n',
  );
  write(
    resolve(tmpRoot, 'workspace', 'fisher', 'config', 'external-activity.yml'),
    'collector:\n  channels: []\ndrive:\n  enabled: false\n  folders: []\n  shared_drives: []\ngithub:\n  enabled: false\n  repos: []\nmeeting:\n  enabled: false\n',
  );
  mkdirSync(resolve(tmpRoot, 'workspace', 'alice'), { recursive: true });
}

describe('desk-connectors', () => {
  beforeEach(setupRepo);
  afterEach(() => rmSync(tmpRoot, { recursive: true, force: true }));

  it('extracts Google Drive folder IDs from URLs and bare IDs', () => {
    assert.equal(
      extractDriveFolderId('https://drive.google.com/drive/folders/1AbC_dEf-123?usp=sharing'),
      '1AbC_dEf-123',
    );
    assert.equal(
      extractDriveFolderId('https://drive.google.com/open?id=9ZyX_wVu-456&authuser=0'),
      '9ZyX_wVu-456',
    );
    assert.equal(extractDriveFolderId('bareFolderId789'), 'bareFolderId789');
  });

  it('renders a Slack App manifest with required scopes', () => {
    const out = renderSlackAppManifest({ botName: 'acme-desk' });
    assert.equal(out.source, 'slack');
    assert.equal(out.create_app_url, 'https://api.slack.com/apps?new_app=1');
    assert.equal(out.manifest.display_information.name, 'acme-desk');
    assert.ok(out.manifest.oauth_config.scopes.bot.includes('channels:history'));
    assert.ok(out.manifest.oauth_config.scopes.bot.includes('users:read'));
    assert.equal(out.instructions.join('\n').includes('--set-env SLACK_BOT_TOKEN='), false);
    assert.equal(out.instructions.join('\n').includes('./hey connector secret slack'), true);
  });

  it('scaffolds empty .env secret slots out-of-band without leaking secrets', () => {
    upsertEnvVariables(resolve(tmpRoot, '.env'), { NOTION_TOKEN: 'ntn-existing-keep' });

    const prep = prepareConnectorSecretSlots(tmpRoot, 'slack');
    assert.equal(prep.ok, true);
    assert.deepEqual(prep.scaffolded_empty_keys, ['SLACK_BOT_TOKEN']);
    assert.equal(prep.credentials_ready, false);
    assert.deepEqual(prep.missing_env_keys, ['SLACK_BOT_TOKEN']);
    assert.equal(prep.tty_command, './hey connector secret slack');

    const envBefore = parseEnvFile(resolve(tmpRoot, '.env'));
    assert.equal(envBefore.SLACK_BOT_TOKEN, '');
    assert.equal(envBefore.NOTION_TOKEN, 'ntn-existing-keep');

    // Simulate user entering secret out-of-band directly into .env
    upsertEnvVariables(resolve(tmpRoot, '.env'), { SLACK_BOT_TOKEN: 'xoxb-out-of-band-secret' });
    const after = prepareConnectorSecretSlots(tmpRoot, 'slack');
    assert.equal(after.credentials_ready, true);
    assert.deepEqual(after.scaffolded_empty_keys, []);
    assert.deepEqual(after.missing_env_keys, []);
    assert.equal(JSON.stringify(after).includes('xoxb-out-of-band-secret'), false);
  });

  it('configures connectors atomically without leaking secret values in status', () => {
    const slackRes = configureConnector(tmpRoot, 'slack', {
      mode: 'api-token',
      enabled: true,
      channels: 'C111,C222',
      envUpdates: ['SLACK_BOT_TOKEN=xoxb-top-secret-token'],
    });
    assert.equal(slackRes.ok, true);
    assert.deepEqual(slackRes.env_updated_keys, ['SLACK_BOT_TOKEN']);

    const driveRes = configureConnector(tmpRoot, 'drive', {
      mode: 'api-token',
      enabled: true,
      folders: 'https://drive.google.com/drive/folders/FolderXYZ?usp=drive_link',
    });
    assert.equal(driveRes.ok, true);

    const notionRes = configureConnector(tmpRoot, 'notion', {
      mode: 'agent-mcp',
      enabled: true,
      databases: 'db-uuid-1234',
    });
    assert.equal(notionRes.ok, true);

    const fisherCfg = parseYaml(readFileSync(resolve(tmpRoot, 'workspace', 'fisher', 'config', 'external-activity.yml'), 'utf8'));
    assert.deepEqual(fisherCfg.drive.folders, ['FolderXYZ']);
    assert.equal(fisherCfg.meeting.enabled, true);

    const meetingCfg = parseYaml(readFileSync(resolve(tmpRoot, 'content', 'policies', 'meeting-ingestion.yml'), 'utf8'));
    assert.equal(meetingCfg.notion.enabled, true);
    assert.equal(meetingCfg.notion.database_id, 'db-uuid-1234');
    assert.deepEqual(meetingCfg.notion.known_databases, ['db-uuid-1234']);

    const status = inspectConnectorsStatus(tmpRoot);
    assert.equal(JSON.stringify(status).includes('xoxb-top-secret-token'), false);
    const slackEntry = status.connectors.find((c) => c.source === 'slack');
    assert.equal(slackEntry.enabled, true);
    assert.equal(slackEntry.credentials_ready, true);
    assert.deepEqual(slackEntry.targets, ['C111', 'C222']);
  });

  it('supports agent-mcp test and ergonomic pushAgentActivityEvents with watermark freshness', async () => {
    configureConnector(tmpRoot, 'notion', {
      mode: 'agent-mcp',
      enabled: true,
      databases: 'db-1',
    });

    const testRes = await testConnector(tmpRoot, 'notion');
    assert.equal(testRes.ok, true);
    assert.equal(testRes.mode, 'agent-mcp');

    const beforeStale = checkStaleConnectors(tmpRoot, { maxAgeMinutes: 120 });
    assert.equal(beforeStale.length, 1);
    assert.equal(beforeStale[0].stale_reason, 'never_polled');

    const nowIso = '2026-11-16T03:00:00.000Z';
    const pushRes = await pushAgentActivityEvents({
      repoRoot: tmpRoot,
      defaultWorkspaceOwner: 'alice',
      prepare: true,
      rawInput: JSON.stringify([
        {
          source: 'notion',
          id: 'page-99',
          title: 'Architecture Sync Notes',
          url: 'https://notion.so/page-99',
          changed_at: nowIso,
          summary: 'Agreed to adopt agent-managed crons',
        },
      ]),
    });

    assert.equal(pushRes.event_count, 1);
    assert.equal(pushRes.sources.notion, 1);
    assert.ok(pushRes.prepared);

    const freshCheck = checkStaleConnectors(tmpRoot, {
      maxAgeMinutes: 120,
      now: Date.now() + 5 * 60_000,
    });
    assert.equal(freshCheck.length, 0);

    const staleLater = checkStaleConnectors(tmpRoot, {
      maxAgeMinutes: 120,
      now: Date.now() + 180 * 60_000,
    });
    assert.equal(staleLater.length, 1);
    assert.equal(staleLater[0].stale_reason, 'stale');
  });

  it('distinguishes local_runnable vs shared-host execution_owner and gathers latest timestamps', () => {
    configureConnector(tmpRoot, 'slack', {
      mode: 'api-token',
      enabled: true,
      channels: 'C111',
      envUpdates: ['SLACK_BOT_TOKEN=xoxb-local-secret'],
    });
    // Drive enabled without credentials -> shared-host
    configureConnector(tmpRoot, 'drive', {
      mode: 'api-token',
      enabled: true,
      folders: 'FolderXYZ',
    });

    const eventsTs = '2026-12-01T10:00:00.000Z';
    const knowledgeTs = '2026-12-01T11:30:00.000Z';
    write(
      resolve(tmpRoot, '.hey', 'external-activity', 'events.jsonl'),
      `${JSON.stringify({ source: 'slack', changed_at: eventsTs })}\n`,
    );
    write(
      resolve(tmpRoot, 'workspace', 'fisher', 'knowledge', '2026-12.jsonl'),
      `${JSON.stringify({ source: 'drive', changed_at: knowledgeTs })}\n`,
    );

    const status = inspectConnectorsStatus(tmpRoot, {
      maxAgeMinutes: 120,
      now: Date.parse('2026-12-01T12:00:00.000Z'),
    });

    const slack = status.connectors.find((c) => c.source === 'slack');
    assert.equal(slack.local_runnable, true);
    assert.equal(slack.execution_owner, 'local');
    assert.equal(slack.last_polled_at, eventsTs);
    assert.equal(slack.age_minutes, 120);
    assert.equal(slack.stale, false);

    const drive = status.connectors.find((c) => c.source === 'drive');
    assert.equal(drive.local_runnable, false);
    assert.equal(drive.execution_owner, 'shared-host');
    assert.equal(drive.last_polled_at, knowledgeTs);
    assert.equal(drive.age_minutes, 30);

    assert.deepEqual(status.local_runnable_sources, ['slack']);
  });

  it('renders Gmail OAuth URL with required scopes without leaking client secret', async () => {
    write(
      resolve(tmpRoot, '.env'),
      'GMAIL_CLIENT_ID=test-client-id.apps.googleusercontent.com\nGMAIL_CLIENT_SECRET=super-secret-value\n',
    );
    const out = await renderGmailOAuthUrl(tmpRoot, { redirectUri: 'http://localhost:8080/callback' });
    assert.equal(out.ok, true);
    assert.equal(out.source, 'gmail');
    assert.equal(out.redirect_uri, 'http://localhost:8080/callback');
    assert.ok(out.auth_url.includes('accounts.google.com'));
    assert.ok(out.auth_url.includes('access_type=offline'));
    assert.ok(out.auth_url.includes('prompt=consent'));
    assert.ok(out.auth_url.includes('gmail.readonly'));
    assert.ok(out.auth_url.includes('documents.readonly'));
    assert.equal(JSON.stringify(out).includes('super-secret-value'), false);
  });

  it('commits locally in a git-init repo with no origin remote without throwing', async () => {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRoot });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpRoot });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: tmpRoot });
    execFileSync('git', ['add', 'content/'], { cwd: tmpRoot });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRoot });

    const remoteInfo = detectGitRemoteAndBranch(tmpRoot);
    assert.equal(remoteInfo.hasOrigin, false);
    assert.equal(remoteInfo.remote, null);
    assert.equal(remoteInfo.branch, 'main');

    const logs = [];
    const logger = { log: (m) => logs.push(m), error: (m) => logs.push(m) };

    const pullOk = await gitPull(tmpRoot, logger);
    assert.equal(pullOk, true);

    write(resolve(tmpRoot, 'workspace', 'alice', 'note.md'), '# local note\n');
    const committed = gitCommitAndPush(tmpRoot, 'activity: local test', logger);
    assert.equal(committed, true);

    const lastMsg = execFileSync('git', ['log', '-1', '--pretty=%s'], {
      cwd: tmpRoot,
      encoding: 'utf8',
    }).trim();
    assert.equal(lastMsg, 'activity: local test');
  });
});
