import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import {
  formatDateInTz,
  formatTimeInTz,
  isValidTimeZone,
  nowPartsInTz,
  resolveRepoTimezone,
  todayInTz,
} from '../timezone.mjs';
import { normalizeActivityEvent } from '../activity-events.mjs';
import { buildDailyDigest as buildLoopDigest, formatDailyDigest as formatLoopDigest } from '../task-brief.mjs';
import { applySetup, parseEnvFile } from '../desk-setup.mjs';

let sandboxDir;

function writeFile(filePath, content) {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function buildMinimalRepo(root, { member = 'mina', tz = 'UTC' } = {}) {
  writeFile(resolve(root, '.env.example'), 'MEMBER=lead\nLANGUAGE=en\nHEY_TONE=concise\n# TZ=UTC\n');
  writeFile(
    resolve(root, 'content', 'vocab', 'members.yml'),
    `interaction_preference_default: balanced\nmembers:\n  - name: ${member}\n    role: lead\n    interaction_preference: balanced\n  - name: team\n    role: shared\n  - name: system\n    role: agent-runtime\n  - name: agent\n    role: automation\n`,
  );
  writeFile(resolve(root, 'content', 'vocab', 'areas.yml'), 'areas:\n  - name: Team\n    description: Team OS\n');
  writeFile(resolve(root, 'content', 'vocab', 'tags.yml'), 'tags:\n  - Operations\n');
  writeFile(resolve(root, 'content', 'vocab', 'entities.yml'), 'entities: []\n');
  writeFile(
    resolve(root, 'content', 'vocab', 'repos.yml'),
    'orgs:\n  - id: local\n    relationship: local\nrepos:\n  - name: repo\n    org: local\n    status: active\nsituations: []\n',
  );
  writeFile(resolve(root, 'content', 'policies', 'governance.yml'), 'version: 1\n');
  writeFile(resolve(root, 'content', 'policies', 'external-activity.yml'), `digest:\n  timezone: ${tz}\n`);
  writeFile(resolve(root, 'content', 'policies', 'meeting-ingestion.yml'), `defaults:\n  timezone: ${tz}\n`);
  writeFile(resolve(root, 'workspace', 'system', 'config', 'external-activity.yml'), `digest:\n  timezone: ${tz}\ninbox:\n  timezone: ${tz}\n`);
  writeFile(resolve(root, 'index', 'manifest.jsonl'), '');
}

describe('timezone utilities', () => {
  const prevHeyTz = process.env.HEY_TZ;

  beforeEach(() => {
    delete process.env.HEY_TZ;
    sandboxDir = resolve(tmpdir(), `timezone-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(sandboxDir, { recursive: true });
  });

  afterEach(() => {
    if (prevHeyTz === undefined) {
      delete process.env.HEY_TZ;
    } else {
      process.env.HEY_TZ = prevHeyTz;
    }
    rmSync(sandboxDir, { recursive: true, force: true });
  });

  it('validates IANA timezones', () => {
    assert.equal(isValidTimeZone('America/Los_Angeles'), true);
    assert.equal(isValidTimeZone('Europe/London'), true);
    assert.equal(isValidTimeZone('Asia/Seoul'), true);
    assert.equal(isValidTimeZone('UTC'), true);
    assert.equal(isValidTimeZone('Mars/Olympus'), false);
    assert.equal(isValidTimeZone(''), false);
    assert.equal(isValidTimeZone(null), false);
  });

  it('resolves repo timezone with full precedence chain', () => {
    const repo = resolve(sandboxDir, 'repo');
    writeFile(resolve(repo, 'content', 'policies', 'meeting-ingestion.yml'), 'defaults:\n  timezone: Europe/Berlin\n');
    assert.equal(resolveRepoTimezone(repo), 'Europe/Berlin');

    writeFile(resolve(repo, 'content', 'policies', 'external-activity.yml'), 'digest:\n  timezone: Asia/Tokyo\n');
    assert.equal(resolveRepoTimezone(repo), 'Asia/Tokyo');

    writeFile(resolve(repo, '.env'), 'TZ=Europe/London\n');
    assert.equal(resolveRepoTimezone(repo), 'Europe/London');

    process.env.HEY_TZ = 'America/Chicago';
    assert.equal(resolveRepoTimezone(repo), 'America/Chicago');

    assert.equal(resolveRepoTimezone(repo, { tz: 'America/Los_Angeles' }), 'America/Los_Angeles');
  });

  it('formats dates, times, and nowPartsInTz across midnight UTC boundaries', () => {
    const instant = '2026-06-15T03:30:00.000Z';
    assert.equal(formatDateInTz(instant, 'America/Los_Angeles'), '2026-06-14');
    assert.equal(formatTimeInTz(instant, 'America/Los_Angeles'), '20:30');
    assert.equal(formatDateInTz(instant, 'Europe/London'), '2026-06-15');
    assert.equal(formatTimeInTz(instant, 'Europe/London'), '04:30');

    const parts = nowPartsInTz(instant, 'America/Los_Angeles');
    assert.equal(parts.date, '2026-06-14');
    assert.equal(parts.time, '20:30');
    assert.equal(parts.timeZone, 'America/Los_Angeles');

    const overridden = nowPartsInTz(instant, 'America/Los_Angeles', '2026-06-20');
    assert.equal(overridden.date, '2026-06-20');
    assert.equal(typeof todayInTz('UTC'), 'string');
  });

  it('normalizes activity events in America/Los_Angeles vs Europe/London across midnight UTC', () => {
    const baseEvent = {
      source: 'github',
      object_type: 'pull_request',
      object_id: 'pr-42',
      object_title: 'Midnight boundary test',
      object_url: 'https://github.com/org/repo/pull/42',
      actor: 'mina',
      workspace_owner: 'mina',
      changed_at: '2026-06-15T03:30:00.000Z',
      native_change_id: 'commit-1',
      summary: 'Test midnight boundary',
    };

    const laEvent = normalizeActivityEvent(baseEvent, { tz: 'America/Los_Angeles' });
    assert.equal(laEvent.kst_date, '2026-06-14');
    assert.equal(laEvent.local_date, '2026-06-14');
    assert.equal(laEvent.kst_time, '20:30');
    assert.equal(laEvent.local_time, '20:30');
    assert.equal(laEvent.timezone, 'America/Los_Angeles');

    const londonEvent = normalizeActivityEvent(baseEvent, { tz: 'Europe/London' });
    assert.equal(londonEvent.kst_date, '2026-06-15');
    assert.equal(londonEvent.local_date, '2026-06-15');
    assert.equal(londonEvent.kst_time, '04:30');
    assert.equal(londonEvent.local_time, '04:30');
    assert.equal(londonEvent.timezone, 'Europe/London');
  });

  it('builds and formats loop digest using resolved repo timezone', () => {
    const laRepo = resolve(sandboxDir, 'la-repo');
    buildMinimalRepo(laRepo, { member: 'mina', tz: 'America/Los_Angeles' });
    writeFile(resolve(laRepo, '.env'), 'MEMBER=mina\nTZ=America/Los_Angeles\n');

    const laDigest = buildLoopDigest(laRepo, { member: 'mina' });
    assert.equal(laDigest.timezone, 'America/Los_Angeles');
    const laMd = formatLoopDigest(laDigest);
    assert.doesNotMatch(laMd, /Generated at .* KST/);

    const londonRepo = resolve(sandboxDir, 'london-repo');
    buildMinimalRepo(londonRepo, { member: 'mina', tz: 'Europe/London' });
    writeFile(resolve(londonRepo, '.env'), 'MEMBER=mina\nTZ=Europe/London\n');

    const londonDigest = buildLoopDigest(londonRepo, { member: 'mina' });
    assert.equal(londonDigest.timezone, 'Europe/London');
    const londonMd = formatLoopDigest(londonDigest);
    assert.doesNotMatch(londonMd, /Generated at .* KST/);
  });

  it('persists timezone in applySetup for America/Los_Angeles and Europe/London', () => {
    const repo = resolve(sandboxDir, 'setup-la');
    buildMinimalRepo(repo, { member: 'lead', tz: 'UTC' });

    const res = applySetup(repo, {
      mode: 'init',
      member: 'mina',
      tz: 'America/Los_Angeles',
      runUpgrade: false,
      scanSiblings: false,
    });

    assert.equal(res.ok, true);
    assert.equal(res.timezone, 'America/Los_Angeles');
    assert.equal(parseEnvFile(resolve(repo, '.env')).TZ, 'America/Los_Angeles');
    assert.match(readFileSync(resolve(repo, 'content', 'policies', 'external-activity.yml'), 'utf8'), /timezone:\s*America\/Los_Angeles/);
    assert.match(readFileSync(resolve(repo, 'content', 'policies', 'meeting-ingestion.yml'), 'utf8'), /timezone:\s*America\/Los_Angeles/);
    assert.match(readFileSync(resolve(repo, 'workspace', 'system', 'config', 'external-activity.yml'), 'utf8'), /timezone:\s*America\/Los_Angeles/);

    const repoLon = resolve(sandboxDir, 'setup-lon');
    buildMinimalRepo(repoLon, { member: 'lead', tz: 'UTC' });
    const resLon = applySetup(repoLon, {
      mode: 'init',
      member: 'mina',
      tz: 'Europe/London',
      runUpgrade: false,
      scanSiblings: false,
    });
    assert.equal(resLon.timezone, 'Europe/London');
    assert.equal(parseEnvFile(resolve(repoLon, '.env')).TZ, 'Europe/London');
  });
});
