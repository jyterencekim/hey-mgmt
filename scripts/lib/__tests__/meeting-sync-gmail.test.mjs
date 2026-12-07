import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { __testables__ } from '../meeting-sync/gmail.mjs';
import { createGoogleOAuthClient } from '../meeting-sync/google-auth.mjs';
import { renderGmailOAuthUrl } from '../desk-connectors.mjs';

const html = readFileSync(new URL('./fixtures/gmail-gemini-notification.html', import.meta.url), 'utf8');

function fakeMessage() {
  return {
    id: 'msg-123',
    threadId: 'thread-123',
    internalDate: String(Date.parse('2026-03-23T01:00:00Z')),
    payload: {
      headers: [
        { name: 'From', value: 'Gemini <gemini-notes@google.com>' },
        { name: 'To', value: 'alice@example.com' },
        { name: 'Subject', value: 'Notes: “(Confirmed) Core Platform Daily” Mar 23, 2026' },
      ],
      parts: [
        {
          mimeType: 'text/html',
          body: { data: Buffer.from(html).toString('base64url') },
        },
      ],
    },
  };
}

describe('meeting sync gmail parsing', () => {
  it('extracts the open meeting notes link ahead of attachment links', () => {
    const normalized = __testables__.normalizeNotificationMessage({
      message: fakeMessage(),
      config: {
        gmail: {
          allowed_sender: 'gemini-notes@google.com',
          subject_prefix: 'Notes:',
          link_priority: ['open_meeting_notes', 'attachment'],
        },
      },
    });

    assert.equal(normalized.google_doc_id, 'doc_12345');
    assert.equal(normalized.google_doc_url, 'https://docs.google.com/document/d/doc_12345/edit?usp=sharing');
    assert.equal(normalized.title, 'Core Platform Daily');
    assert.equal(normalized.parse_status, 'linked');
  });

  it('classifies drive links as attachment fallbacks', () => {
    const ids = __testables__.extractGoogleIds('https://drive.google.com/file/d/file_98765/view?usp=sharing');
    assert.deepEqual(ids, {
      google_doc_id: null,
      google_file_id: 'file_98765',
    });
  });

  it('creates an OAuth2 client and renders auth URL via @googleapis/gmail', async () => {
    const prev = {
      GMAIL_CLIENT_ID: process.env.GMAIL_CLIENT_ID,
      GMAIL_CLIENT_SECRET: process.env.GMAIL_CLIENT_SECRET,
      GMAIL_REFRESH_TOKEN: process.env.GMAIL_REFRESH_TOKEN,
    };
    const tempDir = mkdtempSync(join(tmpdir(), 'hey-gmail-oauth-'));
    try {
      delete process.env.GMAIL_CLIENT_ID;
      delete process.env.GMAIL_CLIENT_SECRET;
      delete process.env.GMAIL_REFRESH_TOKEN;
      assert.throws(() => createGoogleOAuthClient(), /Missing Google OAuth credentials/);

      process.env.GMAIL_CLIENT_ID = 'client-id';
      process.env.GMAIL_CLIENT_SECRET = 'client-secret';
      process.env.GMAIL_REFRESH_TOKEN = 'refresh-token';
      const client = createGoogleOAuthClient();
      assert.equal(typeof client.generateAuthUrl, 'function');
      assert.equal(client.credentials.refresh_token, 'refresh-token');

      delete process.env.GMAIL_CLIENT_ID;
      delete process.env.GMAIL_CLIENT_SECRET;
      delete process.env.GMAIL_REFRESH_TOKEN;
      writeFileSync(join(tempDir, '.env'), 'GMAIL_CLIENT_ID=test-id\nGMAIL_CLIENT_SECRET=test-secret\n', 'utf8');
      const rendered = await renderGmailOAuthUrl(tempDir, { redirectUri: 'http://localhost:9999/cb' });
      assert.equal(rendered.ok, true);
      assert.match(rendered.auth_url, /accounts\.google\.com/);
      assert.match(rendered.auth_url, /test-id/);
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
      for (const [key, value] of Object.entries(prev)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });
});
