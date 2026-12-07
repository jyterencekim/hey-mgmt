import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, dirname, resolve } from 'node:path';
import { stdin as input } from 'node:process';
import { fileURLToPath } from 'node:url';
import {
  prepareConnectorSecretSlots,
  renderSlackAppManifest,
  testConnector,
} from './desk-connectors.mjs';
import { parseEnvFile, upsertEnvVariables } from './desk-setup.mjs';

const DEFAULT_TIMEOUT_SECONDS = 600;
const MAX_BODY_BYTES = 64 * 1024;

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function timingSafeEqualStr(a, b) {
  const bufA = Buffer.from(String(a ?? ''), 'utf8');
  const bufB = Buffer.from(String(b ?? ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

const CONNECTOR_UI_SPECS = {
  slack: {
    title_ko: 'Slack 워크스페이스 연결 키 설정',
    title_en: 'Connect Slack Workspace',
    purpose_ko: '지정한 Slack 채널의 대화와 알림을 읽어오기 위해 봇 토큰을 로컬 .env에 저장합니다.',
    purpose_en: 'Stores a read-scoped Slack Bot Token in your local .env so hey-mgmt can sync channel activity.',
    steps_ko: [
      '아래 "Slack 앱 설정(Manifest JSON) 복사" 버튼을 눌러 설정을 복사한 뒤 Slack 앱 생성 페이지를 여세요.',
      '"From an app manifest"를 선택해 붙여넣고 워크스페이스에 앱을 설치하세요.',
      '설치 후 OAuth & Permissions 화면에서 Bot User OAuth Token (xoxb-...)을 복사해 아래에 입력하세요.',
    ],
    steps_en: [
      'Copy the Manifest JSON below and open the Slack App creation page.',
      'Choose "From an app manifest", paste the JSON, and install the app to your workspace.',
      'Copy the Bot User OAuth Token (xoxb-...) from OAuth & Permissions and paste it below.',
    ],
    external_url: 'https://api.slack.com/apps?new_app=1',
    external_label_ko: 'Slack 앱 생성 페이지 열기',
    external_label_en: 'Open Slack App Creator',
    supports_live_verify: true,
    fields: [
      {
        key: 'SLACK_BOT_TOKEN',
        secret: true,
        question_ko: 'Slack 앱 설치 후 발급된 Bot User OAuth Token을 입력해 주세요',
        question_en: 'What is the Bot User OAuth Token for your Slack app?',
        help_ko: 'xoxb- 로 시작하는 봇 토큰이어야 합니다 (xapp- 앱 레벨 토큰은 다른 용도입니다).',
        help_en: 'Must start with xoxb- (bot user token).',
        placeholder: 'xoxb-...',
        expected_prefix: 'xoxb-',
      },
    ],
  },
  notion: {
    title_ko: 'Notion 통합 시크릿 설정',
    title_en: 'Connect Notion Integration',
    purpose_ko: 'Notion 회의록 및 데이터베이스를 가져오기 위해 Internal Integration Secret을 로컬 .env에 저장합니다.',
    purpose_en: 'Stores your Notion Internal Integration Secret in local .env to import pages and databases.',
    steps_ko: [
      'Notion My Integrations 페이지에서 새 Internal Integration을 만드세요.',
      '발급된 Internal Integration Secret (ntn_... 또는 secret_...)을 복사해 아래에 입력하세요.',
      '연결할 Notion 페이지/DB 우측 상단 ••• → Connections에서 방금 만든 통합을 추가하세요.',
    ],
    steps_en: [
      'Create a new Internal Integration in Notion My Integrations.',
      'Copy the Internal Integration Secret (ntn_... or secret_...) and paste it below.',
      'Share target Notion databases/pages via ••• → Connections with that integration.',
    ],
    external_url: 'https://www.notion.so/profile/integrations',
    external_label_ko: 'Notion 통합 페이지 열기',
    external_label_en: 'Open Notion Integrations',
    supports_live_verify: true,
    fields: [
      {
        key: 'NOTION_TOKEN',
        secret: true,
        question_ko: 'Notion 프라이빗 통합 시크릿(Internal Integration Secret)을 입력해 주세요',
        question_en: 'What is your Notion Internal Integration Secret?',
        help_ko: '보통 ntn_ 또는 secret_ 로 시작합니다.',
        help_en: 'Typically starts with ntn_ or secret_.',
        placeholder: 'ntn_...',
        expected_prefix: '',
      },
    ],
  },
  confluence: {
    title_ko: 'Atlassian Confluence 연결 정보 설정',
    title_en: 'Connect Atlassian Confluence',
    purpose_ko: '팀 Confluence 스페이스의 문서를 동기화하기 위한 계정 이메일, 도메인, API 토큰을 저장합니다.',
    purpose_en: 'Stores your Atlassian email, site URL, and API token in local .env to sync Confluence spaces.',
    steps_ko: [
      'Atlassian 계정 보안 페이지에서 새 API 토큰을 생성해 복사하세요.',
      'Confluence 로그인 이메일, 팀 Atlassian 주소, API 토큰을 아래 질문에 맞게 입력하세요.',
    ],
    steps_en: [
      'Create and copy an API token from Atlassian Account Security.',
      'Enter your Atlassian login email, workspace URL, and API token below.',
    ],
    external_url: 'https://id.atlassian.com/manage-profile/security/api-tokens',
    external_label_ko: 'Atlassian API 토큰 발급 열기',
    external_label_en: 'Open Atlassian API Tokens',
    supports_live_verify: true,
    fields: [
      {
        key: 'ATLASSIAN_EMAIL',
        secret: false,
        question_ko: 'Confluence 로그인에 사용하는 이메일 주소는 무엇인가요?',
        question_en: 'Which email address do you use to sign in to Confluence?',
        help_ko: 'Atlassian 계정 이메일 (예: min@company.com)',
        help_en: 'Your Atlassian account email.',
        placeholder: 'you@company.com',
        expected_prefix: '',
      },
      {
        key: 'ATLASSIAN_BASE_URL',
        secret: false,
        question_ko: '우리 팀의 Atlassian 웹 주소(도메인)는 무엇인가요?',
        question_en: 'What is your Atlassian site base URL?',
        help_ko: 'https:// 로 시작하는 기본 도메인까지만 입력하세요.',
        help_en: 'Base site URL starting with https:// (no trailing /wiki).',
        placeholder: 'https://your-team.atlassian.net',
        expected_prefix: 'https://',
      },
      {
        key: 'ATLASSIAN_API_TOKEN',
        secret: true,
        question_ko: '발급받은 Atlassian API 토큰을 입력해 주세요',
        question_en: 'Paste your Atlassian API token',
        help_ko: '브라우저에서 한 번만 표시되는 API 토큰 문자열입니다.',
        help_en: 'Personal Atlassian API token.',
        placeholder: 'ATATT3x...',
        expected_prefix: '',
      },
    ],
  },
  drive: {
    title_ko: 'Google Drive 서비스 계정 키 연결',
    title_en: 'Connect Google Drive Service Account',
    purpose_ko: '공유된 Google Drive 폴더의 문서를 읽기 전용으로 동기화하기 위해 서비스 계정 JSON 파일 경로를 등록합니다.',
    purpose_en: 'Registers the local path to your Google Cloud Service Account JSON key for read-only Drive sync.',
    steps_ko: [
      'Google Cloud Console에서 Drive API가 켜진 서비스 계정의 JSON 키 파일을 다운로드하세요.',
      '해당 파일의 전체 경로를 아래에 입력하고, 동기화할 Drive 폴더에 서비스 계정 이메일을 "뷰어"로 공유하세요.',
    ],
    steps_en: [
      'Download a JSON key for a Google Cloud Service Account with Drive API enabled.',
      'Enter its local file path below and share target Drive folders with its client_email as Viewer.',
    ],
    external_url: 'https://console.cloud.google.com/iam-admin/serviceaccounts',
    external_label_ko: 'Google Cloud 서비스 계정 열기',
    external_label_en: 'Open Google Cloud Service Accounts',
    supports_live_verify: true,
    fields: [
      {
        key: 'GOOGLE_SERVICE_ACCOUNT_JSON_PATH',
        secret: false,
        question_ko: '컴퓨터에 저장된 Google Cloud 서비스 계정 JSON 키 파일의 전체 경로를 입력해 주세요',
        question_en: 'What is the full local path to your Google Service Account JSON key file?',
        help_ko: '예: /Users/yourname/.config/hey-mgmt/drive-sa.json',
        help_en: 'Absolute path to the downloaded .json key file.',
        placeholder: '/Users/.../service-account.json',
        expected_prefix: '',
      },
    ],
  },
  gmail: {
    title_ko: 'Gmail OAuth 클라이언트 설정',
    title_en: 'Connect Gmail OAuth Client',
    purpose_ko: 'Gmail 회의록을 읽기 전용으로 가져오기 위해 Google OAuth 클라이언트 정보를 로컬 .env에 저장합니다.',
    purpose_en: 'Stores your Google OAuth 2.0 Client ID and Client Secret in local .env for read-only Gmail sync.',
    steps_ko: [
      'Google Cloud Console → 사용자 인증 정보에서 데스크톱/웹 OAuth 2.0 클라이언트 ID를 생성하세요.',
      '아래에 Client ID와 Client Secret을 저장한 뒤, 다음 단계에서 브라우저 OAuth 동의를 완료하세요.',
    ],
    steps_en: [
      'Create an OAuth 2.0 Client ID in Google Cloud Console Credentials.',
      'Save Client ID and Client Secret below, then complete the browser OAuth consent flow next.',
    ],
    external_url: 'https://console.cloud.google.com/apis/credentials',
    external_label_ko: 'Google Cloud 인증 정보 열기',
    external_label_en: 'Open Google Cloud Credentials',
    supports_live_verify: false,
    fields: [
      {
        key: 'GMAIL_CLIENT_ID',
        secret: false,
        question_ko: 'Google OAuth 2.0 클라이언트 ID를 입력해 주세요',
        question_en: 'What is your Google OAuth 2.0 Client ID?',
        help_ko: '보통 .apps.googleusercontent.com 으로 끝납니다.',
        help_en: 'Usually ends with .apps.googleusercontent.com.',
        placeholder: '123456-abc.apps.googleusercontent.com',
        expected_prefix: '',
      },
      {
        key: 'GMAIL_CLIENT_SECRET',
        secret: true,
        question_ko: 'Google OAuth 2.0 클라이언트 보안 비밀번호(Client Secret)를 입력해 주세요',
        question_en: 'What is your Google OAuth 2.0 Client Secret?',
        help_ko: 'GOCSPX-... 로 시작하는 보안 비밀번호입니다.',
        help_en: 'Client secret associated with the OAuth Client ID.',
        placeholder: 'GOCSPX-...',
        expected_prefix: '',
      },
    ],
  },
  github: {
    title_ko: 'GitHub 액세스 토큰 설정',
    title_en: 'Connect GitHub Access Token',
    purpose_ko: 'GitHub PR/이슈 활동 수집을 위해 토큰을 저장합니다 (`gh auth login`이 이미 되어 있다면 생략 가능합니다).',
    purpose_en: 'Stores a GitHub token in local .env (optional if `gh auth login` is already authenticated).',
    steps_ko: [
      '터미널에서 `gh auth login --web`으로 로그인했다면 이 창은 닫으셔도 됩니다.',
      '별도 토큰을 쓰려면 Fine-grained Personal Access Token을 발급받아 아래에 입력하세요.',
    ],
    steps_en: [
      'If you already signed in via `gh auth login --web`, you can cancel and skip this step.',
      'Otherwise, generate a Personal Access Token and paste it below.',
    ],
    external_url: 'https://github.com/settings/personal-access-tokens/new',
    external_label_ko: 'GitHub 토큰 생성 열기',
    external_label_en: 'Open GitHub Token Settings',
    supports_live_verify: true,
    fields: [
      {
        key: 'GITHUB_TOKEN',
        secret: true,
        question_ko: 'GitHub Personal Access Token을 입력해 주세요',
        question_en: 'What is your GitHub Personal Access Token?',
        help_ko: 'ghp_ 또는 github_pat_ 로 시작합니다.',
        help_en: 'Starts with ghp_ or github_pat_.',
        placeholder: 'github_pat_...',
        expected_prefix: '',
      },
    ],
  },
};

export function buildSecretFormSpec(repoRoot, source, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const normalized = String(source ?? '').trim().toLowerCase();
  const rootEnv = parseEnvFile(resolve(root, '.env'));
  const defaultLang = String(options.lang || rootEnv.LANGUAGE || 'ko').trim().toLowerCase().startsWith('en')
    ? 'en'
    : 'ko';

  if (normalized === 'custom') {
    const keys = (Array.isArray(options.customKeys) ? options.customKeys : [options.customKeys])
      .map((k) => String(k ?? '').trim())
      .filter(Boolean);
    if (keys.length === 0) {
      throw new Error("Source 'custom' requires at least one --key <ENV_KEY>.");
    }
    for (const k of keys) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(k)) {
        throw new Error(`Invalid env key '${k}'. Use UPPER_SNAKE_CASE (e.g. MY_API_TOKEN).`);
      }
    }
    const title = String(options.title ?? '').trim() || `환경변수 시크릿 입력 (${keys.join(', ')})`;
    const customQuestion = String(options.question ?? '').trim();
    const customHint = String(options.hint ?? '').trim();
    const docUrl = String(options.docUrl ?? '').trim() || null;

    return {
      source: 'custom',
      repo_name: basename(root),
      lang: defaultLang,
      title_ko: title,
      title_en: String(options.title ?? '').trim() || `Enter Secret (${keys.join(', ')})`,
      purpose_ko: customQuestion || '에이전트 채팅 기록을 거치지 않고 로컬 .env 파일에 안전하게 값을 저장합니다.',
      purpose_en: customQuestion || 'Saves credential values directly into your local .env without passing them through AI chat.',
      steps_ko: customHint ? [customHint] : ['아래 질문에 해당하는 값을 입력하고 저장 버튼을 누르세요.'],
      steps_en: customHint ? [customHint] : ['Enter the requested value(s) below and click Save.'],
      external_url: docUrl,
      external_label_ko: docUrl ? '참고 문서 열기' : null,
      external_label_en: docUrl ? 'Open Reference Link' : null,
      supports_live_verify: false,
      slack_manifest_json: null,
      fields: keys.map((key) => ({
        key,
        secret: true,
        question_ko: customQuestion || `${key} 에 저장할 시크릿 값을 입력해 주세요`,
        question_en: customQuestion || `Enter the value to store in ${key}`,
        help_ko: customHint || '값은 로컬 .env 파일에만 기록됩니다.',
        help_en: customHint || 'Stored only in your local .env file.',
        placeholder: '',
        expected_prefix: '',
        already_set: Boolean(rootEnv[key]),
      })),
    };
  }

  const baseSpec = CONNECTOR_UI_SPECS[normalized];
  if (!baseSpec) {
    throw new Error(
      `Unknown secret source '${source}'. Valid: ${Object.keys(CONNECTOR_UI_SPECS).join(', ')}, custom`,
    );
  }

  const slotStatus = prepareConnectorSecretSlots(root, normalized);
  const presentSet = new Set(slotStatus.present_env_keys ?? []);

  return {
    source: normalized,
    repo_name: basename(root),
    lang: defaultLang,
    title_ko: baseSpec.title_ko,
    title_en: baseSpec.title_en,
    purpose_ko: baseSpec.purpose_ko,
    purpose_en: baseSpec.purpose_en,
    steps_ko: baseSpec.steps_ko,
    steps_en: baseSpec.steps_en,
    external_url: baseSpec.external_url,
    external_label_ko: baseSpec.external_label_ko,
    external_label_en: baseSpec.external_label_en,
    supports_live_verify: baseSpec.supports_live_verify,
    slack_manifest_json:
      normalized === 'slack'
        ? JSON.stringify(renderSlackAppManifest({ botName: `${basename(root)}-desk` }).manifest, null, 2)
        : null,
    fields: baseSpec.fields.map((f) => ({
      ...f,
      already_set: presentSet.has(f.key) || Boolean(rootEnv[f.key]),
    })),
  };
}

export function renderSecretFormHtml(spec, { urlToken, csrfToken, expiresAtMs }) {
  const clientPayload = {
    source: spec.source,
    lang: spec.lang,
    urlToken,
    csrfToken,
    expiresAtMs,
    supportsLiveVerify: spec.supports_live_verify,
    title_ko: spec.title_ko,
    title_en: spec.title_en,
    purpose_ko: spec.purpose_ko,
    purpose_en: spec.purpose_en,
    steps_ko: spec.steps_ko,
    steps_en: spec.steps_en,
    external_label_ko: spec.external_label_ko,
    external_label_en: spec.external_label_en,
    fields: spec.fields,
  };
  const safeJson = JSON.stringify(clientPayload).replace(/</g, '\\u003c');
  const safeManifest = spec.slack_manifest_json
    ? escapeHtml(spec.slack_manifest_json)
    : '';

  const fieldsHtml = spec.fields
    .map((f, idx) => {
      const inputType = f.secret ? 'password' : 'text';
      const setBadge = f.already_set
        ? `<span class="pill pill-ok" data-i18n-ko="이미 설정됨 (비워두면 유지)" data-i18n-en="Already set (leave blank to keep)">이미 설정됨 (비워두면 유지)</span>`
        : `<span class="pill pill-req" data-i18n-ko="입력 필요" data-i18n-en="Required">입력 필요</span>`;
      const toggleBtn = f.secret
        ? `<button type="button" class="btn-ghost toggle-vis" data-target="field-${idx}" data-i18n-ko="보기" data-i18n-en="Show">보기</button>`
        : '';

      return `
      <div class="field-card">
        <div class="field-header">
          <label for="field-${idx}" class="question" data-q-idx="${idx}">${escapeHtml(spec.lang === 'en' ? f.question_en : f.question_ko)}</label>
          ${setBadge}
        </div>
        <div class="field-meta">
          <code class="env-key">${escapeHtml(f.key)}</code>
          <span class="help-text" data-h-idx="${idx}">${escapeHtml(spec.lang === 'en' ? f.help_en : f.help_ko)}</span>
        </div>
        <div class="input-row">
          <input
            id="field-${idx}"
            name="${escapeHtml(f.key)}"
            type="${inputType}"
            placeholder="${escapeHtml(f.placeholder || '')}"
            autocomplete="off"
            autocapitalize="off"
            spellcheck="false"
            data-prefix="${escapeHtml(f.expected_prefix || '')}"
          />
          ${toggleBtn}
        </div>
        <div class="prefix-warn" id="warn-${idx}" hidden></div>
      </div>`;
    })
    .join('\n');

  const manifestHtml = spec.slack_manifest_json
    ? `
    <details class="manifest-box">
      <summary>
        <span data-i18n-ko="Slack 앱 Manifest JSON 보기 / 복사" data-i18n-en="View / Copy Slack App Manifest JSON">Slack 앱 Manifest JSON 보기 / 복사</span>
        <button type="button" id="copy-manifest-btn" class="btn-secondary btn-sm" data-i18n-ko="Manifest JSON 복사" data-i18n-en="Copy Manifest JSON">Manifest JSON 복사</button>
      </summary>
      <pre id="manifest-pre">${safeManifest}</pre>
    </details>`
    : '';

  const extBtnHtml = spec.external_url
    ? `<a class="btn-secondary" href="${escapeHtml(spec.external_url)}" target="_blank" rel="noopener noreferrer" id="ext-link">${escapeHtml(spec.lang === 'en' ? spec.external_label_en : spec.external_label_ko)} ↗</a>`
    : '';

  const verifyBtnHtml = spec.supports_live_verify
    ? `<button type="submit" class="btn-primary" id="submit-verify-btn" data-i18n-ko="연결 확인 후 .env에 저장" data-i18n-en="Verify &amp; Save to .env">연결 확인 후 .env에 저장</button>
       <button type="button" class="btn-secondary" id="submit-plain-btn" data-i18n-ko="확인 건너뛰고 저장" data-i18n-en="Save without live check">확인 건너뛰고 저장</button>`
    : `<button type="submit" class="btn-primary" id="submit-plain-btn" data-i18n-ko=".env에 안전하게 저장" data-i18n-en="Save to .env"> .env에 안전하게 저장</button>`;

  return `<!doctype html>
<html lang="${spec.lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(spec.lang === 'en' ? spec.title_en : spec.title_ko)} — ${escapeHtml(spec.repo_name)}</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f6f7f9;
      --card: #ffffff;
      --border: #dfe3ea;
      --text: #111827;
      --muted: #4b5563;
      --subtle: #f1f5f9;
      --accent: #0f172a;
      --accent-fg: #ffffff;
      --ok-bg: #ecfdf5;
      --ok-fg: #065f46;
      --ok-border: #a7f3d0;
      --warn-bg: #fef2f2;
      --warn-fg: #991b1b;
      --warn-border: #fecaca;
      --amber-bg: #fffbeb;
      --amber-fg: #92400e;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #0b0f17;
        --card: #131924;
        --border: #242e3f;
        --text: #f3f4f6;
        --muted: #9ca3af;
        --subtle: #1b2332;
        --accent: #f8fafc;
        --accent-fg: #0f172a;
        --ok-bg: #052e16;
        --ok-fg: #86efac;
        --ok-border: #14532d;
        --warn-bg: #2a1215;
        --warn-fg: #fca5a5;
        --warn-border: #7f1d1d;
        --amber-bg: #271b07;
        --amber-fg: #fcd34d;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px 16px 48px;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.5;
    }
    .wrap { max-width: 660px; margin: 0 auto; }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      margin-bottom: 14px;
      font-size: 12px;
      color: var(--muted);
      flex-wrap: wrap;
    }
    .badges { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .badge {
      padding: 3px 8px;
      border-radius: 6px;
      background: var(--subtle);
      border: 1px solid var(--border);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11px;
    }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 24px;
      box-shadow: 0 4px 20px rgba(0, 0, 0, 0.05);
    }
    h1 { margin: 0 0 8px; font-size: 20px; line-height: 1.3; }
    .purpose { margin: 0 0 14px; color: var(--muted); font-size: 14px; }
    .trust-note {
      padding: 10px 12px;
      border-radius: 8px;
      background: var(--subtle);
      border: 1px solid var(--border);
      font-size: 13px;
      margin-bottom: 16px;
    }
    .steps {
      margin: 0 0 14px;
      padding-left: 20px;
      font-size: 13.5px;
      color: var(--muted);
    }
    .steps li { margin-bottom: 4px; }
    .ext-row { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 14px; }
    .manifest-box {
      margin-bottom: 16px;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      background: var(--subtle);
    }
    .manifest-box summary {
      cursor: pointer;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      font-size: 13px;
      font-weight: 600;
    }
    .manifest-box pre {
      margin: 10px 0 0;
      padding: 10px;
      border-radius: 6px;
      background: var(--card);
      border: 1px solid var(--border);
      font-size: 11.5px;
      overflow-x: auto;
      max-height: 220px;
    }
    .field-card {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px;
      margin-bottom: 12px;
    }
    .field-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 10px;
      margin-bottom: 6px;
    }
    .question { font-weight: 600; font-size: 14.5px; }
    .field-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
      margin-bottom: 10px;
      font-size: 12.5px;
      color: var(--muted);
    }
    .env-key {
      padding: 2px 6px;
      border-radius: 4px;
      background: var(--subtle);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 11.5px;
    }
    .pill {
      white-space: nowrap;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
    }
    .pill-ok { background: var(--ok-bg); color: var(--ok-fg); border: 1px solid var(--ok-border); }
    .pill-req { background: var(--amber-bg); color: var(--amber-fg); }
    .input-row { display: flex; gap: 8px; }
    input {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: var(--bg);
      color: var(--text);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13.5px;
    }
    input:focus { outline: 2px solid var(--accent); outline-offset: 1px; }
    .prefix-warn {
      margin-top: 6px;
      font-size: 12px;
      color: var(--amber-fg);
    }
    .actions {
      display: flex;
      flex-wrap: wrap;
      gap: 10px;
      margin-top: 16px;
      align-items: center;
    }
    button, a.btn-secondary {
      cursor: pointer;
      border-radius: 8px;
      padding: 10px 14px;
      font-size: 13.5px;
      font-weight: 600;
      text-decoration: none;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      border: 1px solid transparent;
    }
    .btn-primary { background: var(--accent); color: var(--accent-fg); }
    .btn-secondary { background: var(--subtle); color: var(--text); border-color: var(--border); }
    .btn-ghost { background: transparent; color: var(--muted); border-color: var(--border); padding: 8px 11px; font-size: 12.5px; }
    .btn-sm { padding: 5px 10px; font-size: 12px; }
    button:disabled { opacity: 0.55; cursor: not-allowed; }
    .alert {
      margin-top: 14px;
      padding: 12px 14px;
      border-radius: 8px;
      font-size: 13.5px;
    }
    .alert-err { background: var(--warn-bg); color: var(--warn-fg); border: 1px solid var(--warn-border); }
    .alert-ok { background: var(--ok-bg); color: var(--ok-fg); border: 1px solid var(--ok-border); }
  </style>
</head>
<body>
  <div class="wrap">
    <div class="topbar">
      <div class="badges">
        <span class="badge">127.0.0.1</span>
        <span class="badge">${escapeHtml(spec.repo_name)}/.env</span>
        <span class="badge" id="ttl-badge">--:--</span>
      </div>
      <button type="button" id="lang-toggle" class="btn-ghost btn-sm">${spec.lang === 'en' ? '한국어' : 'English'}</button>
    </div>

    <div class="card" id="main-card">
      <h1 id="page-title">${escapeHtml(spec.lang === 'en' ? spec.title_en : spec.title_ko)}</h1>
      <p class="purpose" id="page-purpose">${escapeHtml(spec.lang === 'en' ? spec.purpose_en : spec.purpose_ko)}</p>

      <div class="trust-note" data-i18n-ko="🔒 이 창에서 입력한 값은 내 컴퓨터의 .env 파일에만 직접 저장되며, AI 채팅 기록에는 남지 않습니다." data-i18n-en="🔒 Values entered here go straight to your local .env file and never enter AI chat history.">
        🔒 이 창에서 입력한 값은 내 컴퓨터의 .env 파일에만 직접 저장되며, AI 채팅 기록에는 남지 않습니다.
      </div>

      <ol class="steps" id="steps-list">
        ${(spec.lang === 'en' ? spec.steps_en : spec.steps_ko).map((s) => `<li>${escapeHtml(s)}</li>`).join('')}
      </ol>

      <div class="ext-row">${extBtnHtml}</div>
      ${manifestHtml}

      <form id="secret-form" autocomplete="off">
        ${fieldsHtml}
        <div id="status-box" class="alert" hidden></div>
        <div class="actions">
          ${verifyBtnHtml}
          <button type="button" class="btn-ghost" id="cancel-btn" data-i18n-ko="닫기" data-i18n-en="Cancel">닫기</button>
        </div>
      </form>
    </div>
  </div>

  <script>
    const SPEC = ${safeJson};
    let lang = SPEC.lang || 'ko';

    function applyLang(nextLang) {
      lang = nextLang;
      document.documentElement.lang = lang;
      document.getElementById('lang-toggle').textContent = lang === 'en' ? '한국어' : 'English';
      document.getElementById('page-title').textContent = lang === 'en' ? SPEC.title_en : SPEC.title_ko;
      document.getElementById('page-purpose').textContent = lang === 'en' ? SPEC.purpose_en : SPEC.purpose_ko;
      const stepsEl = document.getElementById('steps-list');
      stepsEl.innerHTML = (lang === 'en' ? SPEC.steps_en : SPEC.steps_ko).map((s) => {
        const li = document.createElement('li');
        li.textContent = s;
        return li.outerHTML;
      }).join('');
      const extLink = document.getElementById('ext-link');
      if (extLink && SPEC.external_label_en) {
        extLink.textContent = (lang === 'en' ? SPEC.external_label_en : SPEC.external_label_ko) + ' ↗';
      }
      document.querySelectorAll('[data-q-idx]').forEach((el) => {
        const f = SPEC.fields[Number(el.dataset.qIdx)];
        if (f) el.textContent = lang === 'en' ? f.question_en : f.question_ko;
      });
      document.querySelectorAll('[data-h-idx]').forEach((el) => {
        const f = SPEC.fields[Number(el.dataset.hIdx)];
        if (f) el.textContent = lang === 'en' ? f.help_en : f.help_ko;
      });
      document.querySelectorAll('[data-i18n-ko]').forEach((el) => {
        el.textContent = lang === 'en' ? el.dataset.i18nEn : el.dataset.i18nKo;
      });
    }

    document.getElementById('lang-toggle').addEventListener('click', () => {
      applyLang(lang === 'en' ? 'ko' : 'en');
    });

    document.querySelectorAll('.toggle-vis').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById(btn.dataset.target);
        if (!inp) return;
        const show = inp.type === 'password';
        inp.type = show ? 'text' : 'password';
        btn.textContent = show ? (lang === 'en' ? 'Hide' : '숨기기') : (lang === 'en' ? 'Show' : '보기');
      });
    });

    document.querySelectorAll('input[data-prefix]').forEach((inp, idx) => {
      inp.addEventListener('input', () => {
        const expected = inp.dataset.prefix;
        const warnEl = document.getElementById('warn-' + idx);
        if (!warnEl || !expected) return;
        const val = inp.value.trim();
        if (val && !val.startsWith(expected)) {
          warnEl.hidden = false;
          warnEl.textContent = lang === 'en'
            ? 'Expected value starting with ' + expected
            : expected + ' 로 시작하는 값인지 확인해 주세요.';
        } else {
          warnEl.hidden = true;
          warnEl.textContent = '';
        }
      });
    });

    const copyBtn = document.getElementById('copy-manifest-btn');
    if (copyBtn) {
      copyBtn.addEventListener('click', async (ev) => {
        ev.preventDefault();
        const text = document.getElementById('manifest-pre')?.textContent || '';
        try {
          await navigator.clipboard.writeText(text);
          copyBtn.textContent = lang === 'en' ? 'Copied!' : '복사됨!';
          setTimeout(() => {
            copyBtn.textContent = lang === 'en' ? 'Copy Manifest JSON' : 'Manifest JSON 복사';
          }, 1800);
        } catch {
          copyBtn.textContent = lang === 'en' ? 'Select & Copy below' : '아래 텍스트를 직접 복사하세요';
        }
      });
    }

    function updateCountdown() {
      const rem = Math.max(0, Math.floor((SPEC.expiresAtMs - Date.now()) / 1000));
      const mm = String(Math.floor(rem / 60)).padStart(2, '0');
      const ss = String(rem % 60).padStart(2, '0');
      const badge = document.getElementById('ttl-badge');
      if (badge) badge.textContent = (lang === 'en' ? 'Expires ' : '만료 ') + mm + ':' + ss;
    }
    updateCountdown();
    const timer = setInterval(updateCountdown, 1000);

    function setBusy(busy) {
      document.querySelectorAll('#secret-form button').forEach((b) => { b.disabled = busy; });
    }

    function showStatus(msg, isError) {
      const box = document.getElementById('status-box');
      box.hidden = false;
      box.className = 'alert ' + (isError ? 'alert-err' : 'alert-ok');
      box.textContent = msg;
    }

    async function submitForm(verify) {
      const values = {};
      SPEC.fields.forEach((f, idx) => {
        const inp = document.getElementById('field-' + idx);
        if (inp) values[f.key] = inp.value;
      });
      setBusy(true);
      showStatus(
        lang === 'en' ? (verify ? 'Verifying & saving...' : 'Saving to .env...') : (verify ? '연결 확인 및 저장 중...' : '.env에 저장 중...'),
        false,
      );
      try {
        const res = await fetch('/s/' + SPEC.urlToken + '/submit', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ csrf_token: SPEC.csrfToken, verify, values }),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          showStatus(data.error || 'Save failed', true);
          setBusy(false);
          return;
        }
        clearInterval(timer);
        const card = document.getElementById('main-card');
        const heading = lang === 'en' ? 'Saved safely to .env' : '.env에 안전하게 저장되었습니다';
        const sub = lang === 'en'
          ? 'You can close this tab now and tell your AI agent "done".'
          : '이제 이 브라우저 창을 닫고 AI에게 "완료"라고 말씀해 주세요.';
        const keysLine = (data.saved_keys || []).join(', ');
        const detail = data.verification_detail ? '<p><strong>' + (lang === 'en' ? 'Connection: ' : '연결 확인: ') + '</strong>' + data.verification_detail.replace(/</g, '&lt;') + '</p>' : '';
        card.innerHTML = '<h1>✅ ' + heading + '</h1>'
          + '<div class="alert alert-ok"><p><strong>Keys:</strong> <code>' + keysLine + '</code></p>' + detail + '</div>'
          + '<p class="purpose" style="margin-top:14px">' + sub + '</p>';
      } catch (err) {
        showStatus(String(err?.message || err), true);
        setBusy(false);
      }
    }

    const form = document.getElementById('secret-form');
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      submitForm(Boolean(SPEC.supportsLiveVerify));
    });

    const plainBtn = document.getElementById('submit-plain-btn');
    if (plainBtn && SPEC.supportsLiveVerify) {
      plainBtn.addEventListener('click', () => submitForm(false));
    }

    document.getElementById('cancel-btn').addEventListener('click', async () => {
      setBusy(true);
      try {
        await fetch('/s/' + SPEC.urlToken + '/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ csrf_token: SPEC.csrfToken }),
        });
      } catch { /* ignore */ }
      clearInterval(timer);
      document.getElementById('main-card').innerHTML = '<h1>' + (lang === 'en' ? 'Closed' : '입력창을 닫았습니다') + '</h1><p class="purpose">' + (lang === 'en' ? 'No changes were saved.' : '변경 사항이 저장되지 않았습니다.') + '</p>';
    });

    applyLang(lang);
  </script>
</body>
</html>`;
}

export function tryOpenBrowser(url) {
  try {
    const plat = process.platform;
    let res;
    if (plat === 'darwin') {
      res = spawnSync('open', [url], { stdio: 'ignore', timeout: 3000 });
    } else if (plat === 'win32') {
      res = spawnSync('cmd', ['/c', 'start', '', url], { stdio: 'ignore', timeout: 3000 });
    } else {
      res = spawnSync('xdg-open', [url], { stdio: 'ignore', timeout: 3000 });
    }
    return { opened: res.status === 0 };
  } catch {
    return { opened: false };
  }
}

function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        req.destroy();
        rejectPromise(new Error('Request body too large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolvePromise(text ? JSON.parse(text) : {});
      } catch {
        rejectPromise(new Error('Invalid JSON request body'));
      }
    });
    req.on('error', rejectPromise);
  });
}

function sessionFilePath(repoRoot) {
  return resolve(repoRoot, '.hey', 'secret-ui-session.json');
}

function removeSessionFile(repoRoot) {
  try {
    rmSync(sessionFilePath(repoRoot), { force: true });
  } catch { /* ignore */ }
}

export async function startEphemeralSecretServer(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const spec = buildSecretFormSpec(root, options.source, options);
  const timeoutSec = Math.max(10, Number(options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS) || DEFAULT_TIMEOUT_SECONDS);
  const expiresAtMs = Date.now() + timeoutSec * 1000;
  const expiresAt = new Date(expiresAtMs).toISOString();

  const urlToken = randomBytes(24).toString('base64url');
  const csrfToken = randomBytes(24).toString('base64url');
  const allowedKeys = new Set(spec.fields.map((f) => f.key));

  let consumed = false;
  let settled = false;
  let resolveDone;
  const waitForCompletion = new Promise((res) => {
    resolveDone = res;
  });

  let boundPort = 0;
  let timeoutHandle = null;

  const closeServerAndResolve = (outcome) => {
    if (settled) return;
    settled = true;
    if (timeoutHandle) clearTimeout(timeoutHandle);
    removeSessionFile(root);
    setTimeout(() => {
      try { server.closeAllConnections?.(); } catch { /* ignore */ }
      server.close(() => resolveDone(outcome));
    }, 120);
  };

  const setSecurityHeaders = (res, contentType = 'application/json; charset=utf-8') => {
    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; img-src data:; form-action 'self'; frame-ancestors 'none'",
    );
  };

  const server = createServer(async (req, res) => {
    const expectedHost = `127.0.0.1:${boundPort}`;
    const expectedOrigin = `http://${expectedHost}`;
    if (req.headers.host !== expectedHost) {
      setSecurityHeaders(res, 'text/plain; charset=utf-8');
      res.writeHead(403);
      res.end('Forbidden: invalid Host header');
      return;
    }

    const reqPath = (req.url || '/').split('?')[0];
    if (req.method === 'GET' && reqPath === `/s/${urlToken}`) {
      if (consumed) {
        setSecurityHeaders(res, 'text/plain; charset=utf-8');
        res.writeHead(410);
        res.end('Session already completed.');
        return;
      }
      setSecurityHeaders(res, 'text/html; charset=utf-8');
      res.writeHead(200);
      res.end(renderSecretFormHtml(spec, { urlToken, csrfToken, expiresAtMs }));
      return;
    }

    if (req.method === 'POST' && (reqPath === `/s/${urlToken}/submit` || reqPath === `/s/${urlToken}/cancel`)) {
      if (req.headers.origin !== expectedOrigin) {
        setSecurityHeaders(res);
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Forbidden: invalid Origin' }));
        return;
      }

      if (consumed) {
        setSecurityHeaders(res);
        res.writeHead(410);
        res.end(JSON.stringify({ ok: false, error: 'Session already completed' }));
        return;
      }

      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        setSecurityHeaders(res);
        res.writeHead(400);
        res.end(JSON.stringify({ ok: false, error: err.message }));
        return;
      }

      if (!timingSafeEqualStr(body?.csrf_token, csrfToken)) {
        setSecurityHeaders(res);
        res.writeHead(403);
        res.end(JSON.stringify({ ok: false, error: 'Forbidden: invalid CSRF token' }));
        return;
      }

      if (reqPath.endsWith('/cancel')) {
        consumed = true;
        setSecurityHeaders(res);
        res.writeHead(200);
        res.end(JSON.stringify({ ok: true, cancelled: true }));
        closeServerAndResolve({ ok: false, status: 'cancelled', source: spec.source });
        return;
      }

      const rawValues = body?.values && typeof body.values === 'object' ? body.values : {};
      const cleanUpdates = {};
      for (const [k, v] of Object.entries(rawValues)) {
        if (!allowedKeys.has(k)) continue;
        const trimmed = String(v ?? '').trim();
        if (trimmed) cleanUpdates[k] = trimmed;
      }

      const envPath = resolve(root, '.env');
      const existingEnv = parseEnvFile(envPath);
      const allKeysAlreadySet = spec.fields.every((f) => Boolean(cleanUpdates[f.key] || existingEnv[f.key]));
      if (Object.keys(cleanUpdates).length === 0 && !allKeysAlreadySet) {
        setSecurityHeaders(res);
        res.writeHead(400);
        res.end(JSON.stringify({
          ok: false,
          error: spec.lang === 'en' ? 'Please enter at least one credential value.' : '최소 1개 이상의 값을 입력해 주세요.',
        }));
        return;
      }

      const envExistedBefore = existsSync(envPath);
      const prevEnvText = envExistedBefore ? readFileSync(envPath, 'utf8') : null;

      if (Object.keys(cleanUpdates).length > 0) {
        upsertEnvVariables(envPath, cleanUpdates);
      }

      let verificationDetail = null;
      const shouldVerify = Boolean(body?.verify) && spec.supports_live_verify;
      if (shouldVerify) {
        try {
          const testRes = await testConnector(root, spec.source);
          verificationDetail = testRes?.detail || 'Verified';
        } catch (err) {
          // Restore prior .env so typos aren't half-saved on failed verification
          if (Object.keys(cleanUpdates).length > 0) {
            if (envExistedBefore && prevEnvText !== null) {
              writeFileSync(envPath, prevEnvText, 'utf8');
            } else {
              rmSync(envPath, { force: true });
            }
          }
          setSecurityHeaders(res);
          res.writeHead(422);
          res.end(JSON.stringify({
            ok: false,
            verify_failed: true,
            error: `${spec.lang === 'en' ? 'Connection check failed' : '연결 확인 실패'}: ${err.message}`,
          }));
          return;
        }
      }

      consumed = true;
      const savedKeys = Object.keys(cleanUpdates);
      let credentialsReady = true;
      if (spec.source !== 'custom') {
        credentialsReady = prepareConnectorSecretSlots(root, spec.source).credentials_ready;
      } else {
        const afterEnv = parseEnvFile(envPath);
        credentialsReady = spec.fields.every((f) => Boolean(afterEnv[f.key]));
      }

      setSecurityHeaders(res);
      res.writeHead(200);
      res.end(JSON.stringify({
        ok: true,
        source: spec.source,
        saved_keys: savedKeys,
        credentials_ready: credentialsReady,
        verification_detail: verificationDetail,
      }));
      closeServerAndResolve({
        ok: true,
        status: 'saved',
        source: spec.source,
        saved_keys: savedKeys,
        credentials_ready: credentialsReady,
        verification_detail: verificationDetail,
      });
      return;
    }

    setSecurityHeaders(res, 'text/plain; charset=utf-8');
    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      boundPort = typeof addr === 'object' && addr ? addr.port : 0;
      resolveListen();
    });
  });

  const url = `http://127.0.0.1:${boundPort}/s/${urlToken}`;
  timeoutHandle = setTimeout(() => {
    closeServerAndResolve({ ok: false, status: 'timeout', source: spec.source });
  }, timeoutSec * 1000);
  timeoutHandle.unref?.();

  const browserOpened = options.openBrowser === false ? false : tryOpenBrowser(url).opened;

  return {
    source: spec.source,
    url,
    port: boundPort,
    expires_at: expiresAt,
    browser_opened: browserOpened,
    waitForCompletion,
    close: async () => closeServerAndResolve({ ok: false, status: 'closed', source: spec.source }),
  };
}

export async function spawnDetachedSecretServer(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const sessPath = sessionFilePath(root);
  if (existsSync(sessPath)) {
    try {
      const old = JSON.parse(readFileSync(sessPath, 'utf8'));
      if (old?.pid && Number.isInteger(old.pid) && old.pid !== process.pid) {
        try { process.kill(old.pid, 'SIGTERM'); } catch { /* ignore stale pid */ }
      }
    } catch { /* ignore */ }
  }

  const workerFile = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [workerFile, '--worker'], {
    cwd: root,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const payload = {
    repoRoot: root,
    source: options.source,
    timeoutSeconds: options.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
    openBrowser: options.openBrowser !== false,
    lang: options.lang,
    customKeys: options.customKeys,
    title: options.title,
    question: options.question,
    hint: options.hint,
    docUrl: options.docUrl,
  };

  child.stdin.write(JSON.stringify(payload));
  child.stdin.end();

  const handshake = await new Promise((resolvePromise, rejectPromise) => {
    let stdoutBuf = '';
    let stderrBuf = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      rejectPromise(new Error(`Timed out waiting for secret UI worker: ${stderrBuf.trim()}`));
    }, 8000);

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8');
      const nl = stdoutBuf.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timer);
        const line = stdoutBuf.slice(0, nl).trim();
        try {
          resolvePromise(JSON.parse(line));
        } catch (err) {
          rejectPromise(new Error(`Invalid handshake from secret UI worker: ${err.message}`));
        }
      }
    });
    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (!stdoutBuf.includes('\n')) {
        rejectPromise(new Error(`Secret UI worker exited early (${code}): ${stderrBuf.trim()}`));
      }
    });
  });

  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();

  return handshake;
}

// Detached worker entrypoint (never receives secret tokens on argv)
if (process.argv.includes('--worker') && process.argv[1] === fileURLToPath(import.meta.url)) {
  (async () => {
    const chunks = [];
    for await (const chunk of input) chunks.push(chunk);
    const opts = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const srv = await startEphemeralSecretServer(opts.repoRoot, opts);

    const sessPath = sessionFilePath(opts.repoRoot);
    mkdirSync(dirname(sessPath), { recursive: true });
    writeFileSync(
      sessPath,
      JSON.stringify({
        pid: process.pid,
        source: srv.source,
        port: srv.port,
        started_at: new Date().toISOString(),
        expires_at: srv.expires_at,
      }, null, 2) + '\n',
      { mode: 0o600 },
    );

    const handshake = {
      ok: true,
      mode: 'ephemeral-web',
      status: 'awaiting_input',
      source: srv.source,
      url: srv.url,
      port: srv.port,
      pid: process.pid,
      browser_opened: srv.browser_opened,
      expires_at: srv.expires_at,
      check_command: srv.source === 'custom'
        ? `./hey connector secret custom ${(opts.customKeys || []).map((k) => `--key ${k}`).join(' ')} --check --json`
        : `./hey connector secret ${srv.source} --check --json`,
    };
    process.stdout.write(`${JSON.stringify(handshake)}\n`);
    await srv.waitForCompletion;
    process.exit(0);
  })().catch((err) => {
    process.stderr.write(`${err?.message || err}\n`);
    process.exit(1);
  });
}
