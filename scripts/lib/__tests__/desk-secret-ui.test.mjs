import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { parseEnvFile, upsertEnvVariables } from '../desk-setup.mjs';
import {
  buildSecretFormSpec,
  startEphemeralSecretServer,
} from '../desk-secret-ui.mjs';

let sandboxDir;

function write(filePath, content) {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, content, 'utf8');
}

function setupRepo() {
  sandboxDir = resolve(tmpdir(), `secret-ui-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  write(resolve(sandboxDir, 'content', 'vocab', 'members.yml'), 'members:\n  - name: min\n    role: lead\n');
  write(
    resolve(sandboxDir, 'content', 'policies', 'external-activity.yml'),
    'sources:\n  slack:\n    enabled: false\n  drive:\n    enabled: false\n',
  );
  write(resolve(sandboxDir, 'content', 'policies', 'meeting-ingestion.yml'), 'defaults:\n  default_owner: min\n');
  write(resolve(sandboxDir, 'workspace', 'system', 'config', 'external-activity.yml'), 'collector:\n  channels: []\n');
}

function extractClientSpec(html) {
  const match = html.match(/const SPEC = (\{[\s\S]*?\});\s*\n\s*let lang =/);
  assert.ok(match, 'HTML must embed client SPEC JSON');
  return JSON.parse(match[1].replace(/\\u003c/g, '<'));
}

function rawHttpRequest(port, { method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolvePromise({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', rejectPromise);
    if (body !== null) req.write(body);
    req.end();
  });
}

describe('desk-secret-ui', () => {
  beforeEach(setupRepo);
  afterEach(() => rmSync(sandboxDir, { recursive: true, force: true }));

  it('builds bilingual question specs and never leaks existing .env secrets', () => {
    upsertEnvVariables(resolve(sandboxDir, '.env'), {
      SLACK_BOT_TOKEN: 'xoxb-super-secret-existing',
      LANGUAGE: 'ko',
    });

    const slackSpec = buildSecretFormSpec(sandboxDir, 'slack');
    assert.equal(slackSpec.source, 'slack');
    assert.equal(slackSpec.lang, 'ko');
    assert.equal(slackSpec.fields[0].already_set, true);
    assert.ok(slackSpec.fields[0].question_ko.includes('Bot User OAuth Token'));
    assert.ok(slackSpec.slack_manifest_json.includes('channels:history'));
    assert.equal(JSON.stringify(slackSpec).includes('xoxb-super-secret-existing'), false);

    const customSpec = buildSecretFormSpec(sandboxDir, 'custom', {
      customKeys: ['PARTNER_WEBHOOK_SECRET'],
      question: '웹훅 서명 검증용 시크릿을 입력해 주세요',
      hint: 'Partner Dashboard -> Webhooks -> Signing Secret',
    });
    assert.equal(customSpec.source, 'custom');
    assert.equal(customSpec.fields[0].key, 'PARTNER_WEBHOOK_SECRET');
    assert.equal(customSpec.fields[0].question_ko, '웹훅 서명 검증용 시크릿을 입력해 주세요');
  });

  it('enforces Host, Origin, CSRF, security headers, saves .env out-of-band, and shuts down', async () => {
    upsertEnvVariables(resolve(sandboxDir, '.env'), {
      NOTION_TOKEN: 'ntn-keep-unrelated-secret',
      LANGUAGE: 'ko',
    });

    const srv = await startEphemeralSecretServer(sandboxDir, {
      source: 'slack',
      openBrowser: false,
      timeoutSeconds: 60,
    });
    const parsedUrl = new URL(srv.url);
    assert.equal(parsedUrl.hostname, '127.0.0.1');
    const port = Number(parsedUrl.port);
    const tokenPath = parsedUrl.pathname;

    // 1. Root & wrong token return 404
    const rootRes = await rawHttpRequest(port, { path: '/' });
    assert.equal(rootRes.status, 404);

    // 2. DNS rebinding / forged Host header rejected with 403
    const badHostRes = await rawHttpRequest(port, {
      path: tokenPath,
      headers: { Host: 'evil.example.com' },
    });
    assert.equal(badHostRes.status, 403);

    // 3. Valid GET serves HTML with security headers, Korean questions, and zero existing secrets
    const getRes = await rawHttpRequest(port, { path: tokenPath });
    assert.equal(getRes.status, 200);
    assert.match(getRes.headers['cache-control'], /no-store/);
    assert.equal(getRes.headers['x-frame-options'], 'DENY');
    assert.match(getRes.headers['content-security-policy'], /default-src 'none'/);
    assert.equal(getRes.text.includes('ntn-keep-unrelated-secret'), false);
    assert.ok(getRes.text.includes('Bot User OAuth Token'));
    assert.ok(getRes.text.includes('channels:history'));

    const clientSpec = extractClientSpec(getRes.text);
    const origin = `http://127.0.0.1:${port}`;

    // 4. Wrong Origin rejected
    const badOriginRes = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: 'http://evil.example.com' },
      body: JSON.stringify({ csrf_token: clientSpec.csrfToken, verify: false, values: { SLACK_BOT_TOKEN: 'xoxb-1' } }),
    });
    assert.equal(badOriginRes.status, 403);

    // 5. Wrong CSRF token rejected
    const badCsrfRes = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ csrf_token: 'wrong-csrf', verify: false, values: { SLACK_BOT_TOKEN: 'xoxb-1' } }),
    });
    assert.equal(badCsrfRes.status, 403);

    // 6. Valid POST writes .env, hides secret in response, preserves unrelated keys, and closes server
    const okRes = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        csrf_token: clientSpec.csrfToken,
        verify: false,
        values: {
          SLACK_BOT_TOKEN: 'xoxb-fresh-web-secret',
          ARBITRARY_UNALLOWED_KEY: 'should-be-ignored',
        },
      }),
    });
    assert.equal(okRes.status, 200);
    assert.equal(okRes.text.includes('xoxb-fresh-web-secret'), false);
    const jsonRes = JSON.parse(okRes.text);
    assert.equal(jsonRes.ok, true);
    assert.deepEqual(jsonRes.saved_keys, ['SLACK_BOT_TOKEN']);
    assert.equal(jsonRes.credentials_ready, true);

    const outcome = await srv.waitForCompletion;
    assert.equal(outcome.ok, true);
    assert.equal(outcome.status, 'saved');

    const envAfter = parseEnvFile(resolve(sandboxDir, '.env'));
    assert.equal(envAfter.SLACK_BOT_TOKEN, 'xoxb-fresh-web-secret');
    assert.equal(envAfter.NOTION_TOKEN, 'ntn-keep-unrelated-secret');
    assert.equal(envAfter.ARBITRARY_UNALLOWED_KEY, undefined);
  });

  it('rolls back .env when live verification fails and allows retry without verification', async () => {
    const srv = await startEphemeralSecretServer(sandboxDir, {
      source: 'drive',
      openBrowser: false,
      timeoutSeconds: 60,
    });
    const parsedUrl = new URL(srv.url);
    const port = Number(parsedUrl.port);
    const tokenPath = parsedUrl.pathname;
    const origin = `http://127.0.0.1:${port}`;

    const getRes = await rawHttpRequest(port, { path: tokenPath });
    const clientSpec = extractClientSpec(getRes.text);

    // Live verify against nonexistent service account path -> 422 + rollback
    const failVerify = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        csrf_token: clientSpec.csrfToken,
        verify: true,
        values: { GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/nonexistent/sa.json' },
      }),
    });
    assert.equal(failVerify.status, 422);
    const failJson = JSON.parse(failVerify.text);
    assert.equal(failJson.verify_failed, true);
    const envDuringFail = parseEnvFile(resolve(sandboxDir, '.env'));
    assert.equal(envDuringFail.GOOGLE_SERVICE_ACCOUNT_JSON_PATH, '');

    // Retry with verify: false -> 200 and saved
    const retryRes = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        csrf_token: clientSpec.csrfToken,
        verify: false,
        values: { GOOGLE_SERVICE_ACCOUNT_JSON_PATH: '/tmp/later-sa.json' },
      }),
    });
    assert.equal(retryRes.status, 200);
    await srv.waitForCompletion;
    assert.equal(parseEnvFile(resolve(sandboxDir, '.env')).GOOGLE_SERVICE_ACCOUNT_JSON_PATH, '/tmp/later-sa.json');
  });

  it('spawns detached background worker via CLI --web --spawn --no-open --json and completes on submit', async () => {
    const cliOut = execFileSync(
      process.execPath,
      [
        resolve(process.cwd(), 'scripts/hey.mjs'),
        'connector',
        'secret',
        'custom',
        '--key',
        'WEBHOOK_SIGNING_SECRET',
        '--question',
        '웹훅 서명 시크릿을 입력해 주세요',
        '--web',
        '--spawn',
        '--no-open',
        '--json',
      ],
      { cwd: sandboxDir, env: { ...process.env, HEY_REPO_ROOT: sandboxDir }, encoding: 'utf8' },
    );

    const handshake = JSON.parse(cliOut);
    assert.equal(handshake.ok, true);
    assert.equal(handshake.status, 'awaiting_input');
    assert.equal(handshake.source, 'custom');
    assert.equal(handshake.browser_opened, false);
    assert.ok(handshake.url.startsWith('http://127.0.0.1:'));
    assert.equal(existsSync(resolve(sandboxDir, '.hey', 'secret-ui-session.json')), true);

    const parsedUrl = new URL(handshake.url);
    const port = Number(parsedUrl.port);
    const tokenPath = parsedUrl.pathname;
    const origin = `http://127.0.0.1:${port}`;

    const getRes = await rawHttpRequest(port, { path: tokenPath });
    assert.equal(getRes.status, 200);
    assert.ok(getRes.text.includes('웹훅 서명 시크릿을 입력해 주세요'));
    const clientSpec = extractClientSpec(getRes.text);

    const postRes = await rawHttpRequest(port, {
      method: 'POST',
      path: `${tokenPath}/submit`,
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({
        csrf_token: clientSpec.csrfToken,
        verify: false,
        values: { WEBHOOK_SIGNING_SECRET: 'whsec_detached_ok' },
      }),
    });
    assert.equal(postRes.status, 200);
    assert.equal(parseEnvFile(resolve(sandboxDir, '.env')).WEBHOOK_SIGNING_SECRET, 'whsec_detached_ok');

    // Wait briefly for detached worker to clean up session file and exit
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(existsSync(resolve(sandboxDir, '.hey', 'secret-ui-session.json')), false);
  });
});
