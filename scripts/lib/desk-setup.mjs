import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { CAPABILITIES, cmpVersion } from './capabilities.mjs';
import { buildCatalogDatabase } from './catalog-db.mjs';
import { parseArtifact, writeArtifact } from './content-io.mjs';
import { buildIndexes, validateRepository } from './indexer.mjs';
import { scanEncodedStatus } from './intelligence/lib/encoded-schema.mjs';
import {
  isSystemMemberEntry,
  listMemberEntries,
  listSystemMemberNames,
  resolveSystemMember,
  resolveSystemWorkspaceDir,
} from './members.mjs';
import { isValidTimeZone, resolveRepoTimezone } from './timezone.mjs';

const SYSTEM_MEMBERS = new Set(['team', 'system', 'agent']);
const STARTER_MEMBERS = new Set(['lead', 'member']);
export const UPSTREAM_TEMPLATE_URL = 'https://github.com/jyterencekim/hey-mgmt';
export const DISCLOSURE_MODES = new Set(['ask-sensitive', 'outcomes-only', 'open']);
export const DEFAULT_DISCLOSURE_MODE = 'ask-sensitive';

function renderDisclosureSection(disclosure = DEFAULT_DISCLOSURE_MODE) {
  if (disclosure === 'outcomes-only') {
    return [
      '## Disclosure Policy',
      '',
      '- Mode: `outcomes-only` (prompts and conversational follow-ups are private by default; sharing is opt-in per case via `--consent`; work outcomes and neutral task updates may be recorded without quoting private conversation).',
    ].join('\n');
  }
  if (disclosure === 'open') {
    return [
      '## Disclosure Policy',
      '',
      '- Mode: `open` (mgmt is a team-public document interface; work context and passive insights sync openly while credentials/keys remain blocked and explicitly flagged confidential items still ask first).',
    ].join('\n');
  }
  return [
    '## Disclosure Policy',
    '',
    '- Mode: `ask-sensitive` (mgmt is a team-public document interface; sensitive personal or confidential-looking items require explicit ask-and-permit confirmation case by case before recording to shared files).',
  ].join('\n');
}

function upsertDisclosureInProfile(rawProfile, disclosure) {
  const section = renderDisclosureSection(disclosure);
  const sectionRe = /##\s*Disclosure Policy\b[\s\S]*?(?=\n##\s+|$)/i;
  if (sectionRe.test(rawProfile)) {
    return rawProfile.replace(sectionRe, section).trimEnd() + '\n';
  }
  return `${rawProfile.trimEnd()}\n\n${section}\n`;
}

export function isUpstreamTemplateRemote(remote) {
  const raw = String(remote ?? '').trim();
  if (!raw) return false;
  const normalized = normalizeRemoteBrowseBase(raw);
  if (normalized) {
    return /^https?:\/\/github\.com\/jyterencekim\/hey-mgmt$/i.test(normalized);
  }
  return /jyterencekim\/hey-mgmt(?:\.git)?\/?$/i.test(raw);
}

export function resolveGitSyncMode(gitRemotes) {
  if (!gitRemotes || !gitRemotes.is_git_repo) return 'not-git-repo';
  if (!gitRemotes.origin_url) return 'local-git';
  if (gitRemotes.origin_is_upstream_template) return 'unrehomed-template';
  return 'team-remote';
}

export function inspectGitRemotes(repoRoot) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!existsSync(resolve(root, '.git'))) {
    return {
      is_git_repo: false,
      sync_mode: 'not-git-repo',
      branch: null,
      origin_url: null,
      origin_push_url: null,
      upstream_url: null,
      upstream_push_url: null,
      origin_is_upstream_template: false,
      needs_rehome: false,
    };
  }

  const probe = (args) => {
    const res = runProbe('git', ['-C', root, ...args], root);
    return res.ok && res.output ? res.output : null;
  };

  const originUrl = probe(['remote', 'get-url', 'origin']);
  const originPushUrl = originUrl ? probe(['remote', 'get-url', '--push', 'origin']) : null;
  const upstreamUrl = probe(['remote', 'get-url', 'upstream']);
  const upstreamPushUrl = upstreamUrl ? probe(['remote', 'get-url', '--push', 'upstream']) : null;
  const branch = probe(['symbolic-ref', '--short', 'HEAD']);
  const originIsUpstream = isUpstreamTemplateRemote(originUrl);

  const info = {
    is_git_repo: true,
    branch: branch || 'main',
    origin_url: originUrl,
    origin_push_url: originPushUrl,
    upstream_url: upstreamUrl,
    upstream_push_url: upstreamPushUrl,
    origin_is_upstream_template: originIsUpstream,
    needs_rehome: originIsUpstream,
  };
  return {
    ...info,
    sync_mode: resolveGitSyncMode(info),
  };
}

export function isSystemOrExternalMember(memberEntry) {
  const role = typeof memberEntry === 'object' ? String(memberEntry?.role ?? '').trim().toLowerCase() : '';
  return isSystemMemberEntry(memberEntry) || role.startsWith('external');
}
const TONE_MAP = {
  terse: 'concise',
  concise: 'concise',
  balanced: 'balanced',
  warm: 'coaching',
  coaching: 'coaching',
};

function runProbe(cmd, args, cwd) {
  try {
    const out = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
    return { ok: true, output: out };
  } catch (error) {
    return {
      ok: false,
      output: String(error?.stderr || error?.stdout || error?.message || '').trim(),
    };
  }
}

export function parseEnvFile(envPath) {
  if (!existsSync(envPath)) return {};
  const result = {};
  const raw = readFileSync(envPath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    result[key] = val;
  }
  return result;
}

/**
 * Update or insert env keys without clobbering existing comments or unrelated secrets.
 * Never returns secret values.
 */
export function upsertEnvVariables(envPath, updates = {}) {
  const entries = Object.entries(updates).filter(([key, value]) => key && value !== undefined && value !== null);
  const examplePath = resolve(dirname(envPath), '.env.example');
  let baseText = '';
  if (existsSync(envPath)) {
    baseText = readFileSync(envPath, 'utf8');
  } else if (existsSync(examplePath)) {
    baseText = readFileSync(examplePath, 'utf8');
  }

  let lines = baseText ? baseText.split(/\r?\n/) : [];
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }

  const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  for (const [key, rawValue] of entries) {
    const cleanVal = String(rawValue).replace(/[\r\n]+/g, '\\n');
    const activeRe = new RegExp(`^\\s*${escapeRegex(key)}\\s*=.*$`);
    const commentedRe = new RegExp(`^\\s*#\\s*${escapeRegex(key)}\\s*=.*$`);
    const rendered = `${key}=${cleanVal}`;

    let replaced = false;
    const nextLines = [];
    for (const line of lines) {
      if (activeRe.test(line)) {
        if (!replaced) {
          nextLines.push(rendered);
          replaced = true;
        }
        continue;
      }
      nextLines.push(line);
    }

    if (!replaced) {
      const commentIndex = nextLines.findIndex((line) => commentedRe.test(line));
      if (commentIndex !== -1) {
        nextLines[commentIndex] = rendered;
        replaced = true;
      }
    }

    if (!replaced) {
      nextLines.push(rendered);
    }
    lines = nextLines;
  }

  mkdirSync(dirname(envPath), { recursive: true });
  writeFileSync(envPath, `${lines.join('\n')}\n`, 'utf8');

  return {
    path: envPath,
    updated_keys: entries.map(([key]) => key),
  };
}

function scanSiblingGitRepos(repoRoot) {
  const parent = resolve(repoRoot, '..');
  const selfName = basename(repoRoot);
  if (!existsSync(parent)) return [];

  const found = [];
  let entries = [];
  try {
    entries = readdirSync(parent, { withFileTypes: true });
  } catch {
    return [];
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === selfName || entry.name.startsWith('.')) continue;
    if (/(-worktrees|-wt\b)/.test(entry.name)) continue;
    const fullPath = resolve(parent, entry.name);
    if (!existsSync(resolve(fullPath, '.git'))) continue;
    const remoteProbe = runProbe('git', ['-C', fullPath, 'config', '--get', 'remote.origin.url'], fullPath);
    found.push({
      name: entry.name,
      path: fullPath,
      remote: remoteProbe.ok ? remoteProbe.output : null,
    });
  }

  return found.sort((a, b) => a.name.localeCompare(b.name));
}

function hasStarterLogActivity(repoRoot) {
  for (const starter of STARTER_MEMBERS) {
    const logsDir = resolve(repoRoot, 'workspace', starter, 'logs');
    if (!existsSync(logsDir)) continue;
    try {
      const entries = readdirSync(logsDir);
      if (entries.some((name) => name.endsWith('.md'))) return true;
    } catch { /* ignore */ }
  }
  return false;
}

function readAreasVocab(repoRoot) {
  const path = resolve(repoRoot, 'content', 'vocab', 'areas.yml');
  if (!existsSync(path)) return [];
  const parsed = parseYaml(readFileSync(path, 'utf8')) ?? {};
  return Array.isArray(parsed.areas) ? parsed.areas : [];
}

function probeRuntimeTools(repoRoot) {
  const nodeVersion = process.versions.node;
  const pnpm = runProbe('pnpm', ['--version'], repoRoot);
  const git = runProbe('git', ['--version'], repoRoot);
  const gitUserName = git.ok ? runProbe('git', ['-C', repoRoot, 'config', 'user.name'], repoRoot) : { ok: false, output: '' };
  const gitUserEmail = git.ok ? runProbe('git', ['-C', repoRoot, 'config', 'user.email'], repoRoot) : { ok: false, output: '' };
  const gh = runProbe('gh', ['--version'], repoRoot);
  const ghAuth = gh.ok ? runProbe('gh', ['auth', 'status'], repoRoot) : { ok: false, output: '' };
  const gcm = runProbe('git-credential-manager', ['--version'], repoRoot);
  const sqlite3 = runProbe('sqlite3', ['--version'], repoRoot);
  const ttyd = runProbe('ttyd', ['--version'], repoRoot);
  const tmux = runProbe('tmux', ['-V'], repoRoot);

  return {
    node: {
      installed: true,
      version: nodeVersion,
      ok: cmpVersion(nodeVersion, '22.5.0') >= 0,
      required: '>=22.5.0',
    },
    pnpm: {
      installed: pnpm.ok,
      version: pnpm.ok ? pnpm.output.split('\n')[0] : null,
    },
    git: {
      installed: git.ok,
      version: git.ok ? git.output.split('\n')[0] : null,
      user_name: gitUserName.ok && gitUserName.output ? gitUserName.output : null,
      user_email: gitUserEmail.ok && gitUserEmail.output ? gitUserEmail.output : null,
      identity_configured: Boolean(
        gitUserName.ok && gitUserName.output && gitUserEmail.ok && gitUserEmail.output,
      ),
    },
    gh: {
      installed: gh.ok,
      authenticated: ghAuth.ok,
      version: gh.ok ? gh.output.split('\n')[0] : null,
    },
    gcm: {
      installed: gcm.ok,
      version: gcm.ok ? gcm.output.split('\n')[0] : null,
    },
    sqlite3: {
      installed: sqlite3.ok,
      version: sqlite3.ok ? sqlite3.output.split(' ')[0] : null,
    },
    board_terminal: {
      ttyd: ttyd.ok,
      tmux: tmux.ok,
      ready: ttyd.ok && tmux.ok,
    },
  };
}

function hasActiveMemberLogActivity(repoRoot, member) {
  if (!member) return false;
  const logsDir = resolve(repoRoot, 'workspace', member, 'logs');
  if (!existsSync(logsDir)) return false;
  try {
    return readdirSync(logsDir).some((name) => name.endsWith('.md'));
  } catch {
    return false;
  }
}

function readPackageToolingVersions(repoRoot) {
  const pkgPath = resolve(repoRoot, 'package.json');
  if (!existsSync(pkgPath)) return { version: '0.0.0', skillsVersion: '0.0.0' };
  try {
    const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
    return {
      version: String(pkg.version ?? '0.0.0'),
      skillsVersion: String(pkg.skillsVersion ?? '0.0.0'),
    };
  } catch {
    return { version: '0.0.0', skillsVersion: '0.0.0' };
  }
}

export function readTeamSetupStamp(repoRoot) {
  const govPath = resolve(repoRoot, 'content', 'policies', 'governance.yml');
  if (!existsSync(govPath)) return null;
  try {
    const parsed = parseYaml(readFileSync(govPath, 'utf8')) ?? {};
    return parsed?.x_team_setup && typeof parsed.x_team_setup === 'object'
      ? parsed.x_team_setup
      : null;
  } catch {
    return null;
  }
}

export function writeTeamSetupStamp(repoRoot, patch = {}) {
  const govPath = resolve(repoRoot, 'content', 'policies', 'governance.yml');
  if (!existsSync(govPath)) return null;
  const header = readYamlHeaderComments(govPath);
  const data = parseYaml(readFileSync(govPath, 'utf8')) ?? {};
  const prev = data.x_team_setup && typeof data.x_team_setup === 'object' ? data.x_team_setup : {};
  data.x_team_setup = {
    ...prev,
    ...patch,
  };
  writeFileSync(govPath, `${header}${stringifyYaml(data)}`, 'utf8');
  return data.x_team_setup;
}

const WIZARD_STAGE_NUMBERS = [1, 2, 3, 4, 5];

function validateStageNumber(stageNum) {
  const n = Number(stageNum);
  if (!Number.isInteger(n) || n < 1 || n > 5) {
    throw new Error(`Invalid wizard stage '${stageNum}'. Expected integer 1..5.`);
  }
  return n;
}

export function loadWizardState(repoRoot) {
  const root = resolve(repoRoot ?? process.cwd());
  const statePath = resolve(root, '.hey', 'setup-state.json');
  if (!existsSync(statePath)) {
    return {
      exists: false,
      path: statePath,
      wizard_active: false,
      completed_stages: [],
      skipped_stages: [],
      updated_at: null,
    };
  }
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8'));
    const completed = Array.isArray(parsed.completed_stages)
      ? [...new Set(parsed.completed_stages.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5))].sort((a, b) => a - b)
      : [];
    const skipped = Array.isArray(parsed.skipped_stages)
      ? [...new Set(parsed.skipped_stages.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 5 && !completed.includes(n)))].sort((a, b) => a - b)
      : [];
    return {
      exists: true,
      path: statePath,
      wizard_active: Boolean(parsed.wizard_active),
      completed_stages: completed,
      skipped_stages: skipped,
      updated_at: parsed.updated_at ?? null,
    };
  } catch {
    return {
      exists: false,
      path: statePath,
      wizard_active: false,
      completed_stages: [],
      skipped_stages: [],
      updated_at: null,
    };
  }
}

export function updateWizardState(repoRoot, { completeStages = [], skipStages = [], reset = false, wizardActive } = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const statePath = resolve(root, '.hey', 'setup-state.json');
  if (reset) {
    rmSync(statePath, { force: true });
    return loadWizardState(root);
  }

  const prev = loadWizardState(root);
  const completedSet = new Set(prev.completed_stages);
  const skippedSet = new Set(prev.skipped_stages);

  for (const s of completeStages) {
    const n = validateStageNumber(s);
    completedSet.add(n);
    skippedSet.delete(n);
  }
  for (const s of skipStages) {
    const n = validateStageNumber(s);
    skippedSet.add(n);
    completedSet.delete(n);
  }

  const completed_stages = [...completedSet].sort((a, b) => a - b);
  const skipped_stages = [...skippedSet].sort((a, b) => a - b);
  const doneSet = new Set([...completed_stages, ...skipped_stages]);
  const allDone = WIZARD_STAGE_NUMBERS.every((n) => doneSet.has(n));
  const nextActive = wizardActive !== undefined ? Boolean(wizardActive) : !allDone;

  const payload = {
    updated_at: new Date().toISOString(),
    wizard_active: nextActive,
    completed_stages,
    skipped_stages,
  };
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return {
    exists: true,
    path: statePath,
    ...payload,
  };
}

export function inspectSetupStatus(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const allMembers = listMemberEntries(root);
  const humanMembers = allMembers.filter((m) => !isSystemOrExternalMember(m));
  const externalMembers = allMembers.filter(
    (m) => !isSystemMemberEntry(m) && String(m.role ?? '').trim().toLowerCase().startsWith('external'),
  );
  const areas = readAreasVocab(root);

  const initMarkerPath = resolve(root, '.hey', 'setup-initialized.json');
  const initializedMarker = existsSync(initMarkerPath)
    ? JSON.parse(readFileSync(initMarkerPath, 'utf8'))
    : null;
  const teamSetupStamp = readTeamSetupStamp(root);

  const isStarterState =
    !initializedMarker &&
    !teamSetupStamp &&
    humanMembers.length > 0 &&
    humanMembers.every((m) => STARTER_MEMBERS.has(m.name)) &&
    !hasStarterLogActivity(root);

  const envPath = resolve(root, '.env');
  const envExists = existsSync(envPath);
  const env = parseEnvFile(envPath);
  const member = env.MEMBER ?? '';
  const language = env.LANGUAGE ?? '';
  const tone = env.HEY_TONE ?? '';
  const timezone = env.TZ ?? '';
  const detectedTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const memberInRoster = Boolean(member && humanMembers.some((m) => m.name === member));

  const needsBootstrap =
    !envExists ||
    !member ||
    member === 'your-name' ||
    !memberInRoster ||
    (STARTER_MEMBERS.has(member) && isStarterState);

  const capabilities = CAPABILITIES
    .filter((cap) => !(options.skipRemoteCheck && cap.id === 'tooling-current'))
    .map((cap) => ({
      id: cap.id,
      title: cap.title,
      version: cap.version,
      kind: cap.kind,
      ...cap.check(root),
      hint: cap.hint ?? null,
    }));

  return {
    repo_root: root,
    platform: process.platform,
    needs_bootstrap: needsBootstrap,
    is_starter_state: isStarterState,
    mode_recommendation: isStarterState ? 'init' : 'join',
    initialized_marker: initializedMarker,
    team_setup: teamSetupStamp,
    detected_timezone: detectedTimezone,
    env: {
      exists: envExists,
      member: member || null,
      member_in_roster: memberInRoster,
      language: language || null,
      tone: tone || null,
      timezone: timezone || null,
    },
    members: {
      human: humanMembers.map((m) => ({
        name: m.name,
        role: m.role ?? null,
        interaction_preference: m.interaction_preference ?? null,
      })),
      external: externalMembers.map((m) => ({
        name: m.name,
        role: m.role ?? null,
      })),
      system: allMembers.filter((m) => isSystemMemberEntry(m)).map((m) => m.name),
    },
    areas: areas.map((a) => ({ name: a.name, description: a.description ?? '' })),
    tools: probeRuntimeTools(root),
    capabilities,
    sibling_git_repos: options.scanParent === false ? [] : scanSiblingGitRepos(root),
    git: inspectGitRemotes(root),
    teammate_join_prompt: buildTeammateJoinPrompts(root),
    bridge_prompt: buildCrossRepoBridgePrompts(root),
  };
}

function normalizeRemoteBrowseBase(remote) {
  const trimmed = String(remote ?? '').trim();
  if (!trimmed) return null;
  const scp = trimmed.match(/^[^@]+@([^:]+):(.+?)(?:\.git)?$/);
  if (scp) {
    const host = scp[1].replace(/^github\.com-.+$/, 'github.com');
    return `https://${host}/${scp[2]}`;
  }
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      const cleanPath = url.pathname.replace(/\.git$/, '').replace(/\/+$/, '');
      return `${url.origin}${cleanPath}`;
    }
  } catch { /* ignore local/bare paths */ }
  return null;
}

export function buildCrossRepoBridgePrompts(repoRoot, options = {}) {
  const root = resolve(repoRoot);
  const explicitBase = options.repoUrl ? normalizeRemoteBrowseBase(options.repoUrl) : null;
  const remoteProbe = !explicitBase && existsSync(resolve(root, '.git'))
    ? runProbe('git', ['-C', root, 'config', '--get', 'remote.origin.url'], root)
    : { ok: false, output: '' };
  const rawRemote = remoteProbe.ok ? remoteProbe.output : '';
  const skipTemplateRemote = !explicitBase && isUpstreamTemplateRemote(rawRemote) && basename(root) !== 'hey-mgmt';
  const browseBase = explicitBase ?? (!skipTemplateRemote && rawRemote ? normalizeRemoteBrowseBase(rawRemote) : null);
  const branchProbe = existsSync(resolve(root, '.git'))
    ? runProbe('git', ['-C', root, 'symbolic-ref', '--short', 'HEAD'], root)
    : { ok: false, output: '' };
  const branch = branchProbe.ok && branchProbe.output ? branchProbe.output : 'main';
  const docRef = browseBase
    ? `${browseBase}/blob/${branch}/docs/CROSS_REPO_BRIDGE.md`
    : resolve(root, 'docs', 'CROSS_REPO_BRIDGE.md');

  return {
    doc_ref: docRef,
    ko: `${docRef} 를 참고해서 (로컬에 mgmt repo가 없으면 먼저 클론하고) 지금 이 repo에 mgmt 브릿지를 셋업해줘.`,
    en: `Set up the mgmt cross-repo bridge in this repo following ${docRef} (find local mgmt repo or clone it first).`,
  };
}

export function buildTeammateJoinPrompts(repoRoot) {
  const root = resolve(repoRoot);
  const remotes = inspectGitRemotes(root);
  if (!remotes.origin_url || remotes.origin_is_upstream_template) {
    return null;
  }
  const cloneRef = remotes.origin_url;
  const repoName = basename(root);
  const plainKo = `${cloneRef} 주소의 우리 팀 업무 공간(${repoName})을 내 컴퓨터에 연결해줘(BOOTSTRAP.md 참고). 나는 Git을 써본 적이 없으니 필요한 설치나 GitHub 로그인, 동기화 설정은 네가 맡아서 쉬운 말로 한 단계씩 안내해줘.`;
  const plainEn = `Connect our team workspace (${repoName}) from ${cloneRef} following BOOTSTRAP.md. I have never used Git before, so please guide me in plain everyday language and handle any installs, GitHub sign-in, cloning, and sync setup for me.`;
  const adminChecklistKo = [
    '[팀 관리자 1회 사전 설정 (비개발자 가입·권한 마찰 제거)]',
    '1. GitHub Org Settings → Third-party Access → OAuth application policy에서 "GitHub CLI"와 "Git Credential Manager"를 미리 Approved 처리하면 팀원이 로그인할 때 작은 Grant 버튼을 놓쳐 막히는 문제가 사라집니다.',
    '2. 팀원의 회사 Google/Microsoft 이메일로 Org/Collaborator 초대를 먼저 발송하세요. 비개발자는 초대 링크에서 "Continue with Google" 한 번으로 가입과 인증을 마칠 수 있습니다.',
  ].join('\n');
  const adminChecklistEn = [
    '[Team Admin 1-Time Pre-Setup (Eliminating Signup & Grant Friction)]',
    '1. Under GitHub Organization Settings → Third-party Access → OAuth application policy, pre-approve "GitHub CLI" and "Git Credential Manager" so non-developers never get blocked by missing a tiny Grant button.',
    '2. Send the Org/Collaborator invite to each teammate\'s work Google/Microsoft email so they can join with one click via "Continue with Google".',
  ].join('\n');

  return {
    clone_url: cloneRef,
    ko: `${cloneRef} 를 클론하고 BOOTSTRAP.md를 읽고 내 계정으로 ${repoName} 데스크에 합류(--mode join) 세팅해줘.`,
    en: `Clone ${cloneRef}, read BOOTSTRAP.md, and set up my member desk (--mode join) in ${repoName}.`,
    plain_ko: plainKo,
    plain_en: plainEn,
    admin_checklist_ko: adminChecklistKo,
    admin_checklist_en: adminChecklistEn,
    onboarding_message_ko: [
      `[${repoName} 업무 공간 시작하기 — 3단계]`,
      `1. 컴퓨터용 AI 앱 설치: Claude Desktop(Code 탭), ChatGPT Codex 앱, Cursor, Antigravity 중 1개를 설치하고 로그인하세요. (웹 브라우저 chatgpt.com / claude.ai 창에서는 내 컴퓨터 폴더와 Git에 접근할 수 없어 동작하지 않습니다.)`,
      `2. 초대 메일 확인 & 문서 폴더 열기: 회사 이메일로 온 GitHub 초대 링크를 열고 계정이 없다면 "Continue with Google"로 바로 가입·로그인하세요(별도 초대 수락 버튼을 못 눌러도 AI가 로그인 뒤 자동으로 마무리합니다). 그다음 AI 앱에서 '폴더 열기(Open Folder)'를 눌러 '문서(Documents)' 폴더를 여세요.`,
      `3. 아래 문장을 AI 채팅창에 그대로 붙여넣고 질문에 답하세요 (잘 모르겠으면 "기본값"이라고 답하면 됩니다):`,
      `   "${plainKo}"`,
    ].join('\n'),
    onboarding_message_en: [
      `[Getting Started with ${repoName} — 3 Steps]`,
      `1. Install a desktop AI app: Claude Desktop (Code tab), ChatGPT Codex app, Cursor, or Antigravity. (Browser-only chats such as chatgpt.com / claude.ai cannot access local folders or Git.)`,
      `2. Open your GitHub invite email (if you do not have an account yet, click "Continue with Google" to create one in one step—the AI assistant finishes accepting pending invites after login), then click 'Open Folder' in your AI app and select your Documents folder.`,
      `3. Paste this prompt into the chat and answer the guided questions (reply "default" whenever you want the recommended choice):`,
      `   "${plainEn}"`,
    ].join('\n'),
  };
}

const GLOBAL_DESK_START = '<!-- hey-mgmt:global-desk:start -->';
const GLOBAL_DESK_END = '<!-- hey-mgmt:global-desk:end -->';
const GLOBAL_LINK_TARGETS = ['claude', 'codex', 'gemini', 'agents'];

function getGlobalLinkTargetMap(homeDir) {
  const homeRoot = resolve(homeDir || homedir());
  return {
    claude: { dir: resolve(homeRoot, '.claude'), file: resolve(homeRoot, '.claude', 'CLAUDE.md') },
    codex: { dir: resolve(homeRoot, '.codex'), file: resolve(homeRoot, '.codex', 'AGENTS.md') },
    gemini: { dir: resolve(homeRoot, '.gemini'), file: resolve(homeRoot, '.gemini', 'GEMINI.md') },
    agents: { dir: resolve(homeRoot, '.agents'), file: resolve(homeRoot, '.agents', 'AGENTS.md') },
  };
}

function renderGlobalDeskBlock(repoRoot) {
  const root = resolve(repoRoot);
  return [
    GLOBAL_DESK_START,
    '## Default Work Desk (`hey-mgmt`)',
    '',
    `When the user talks about daily work, tasks, meetings, notes, decisions, inbox, or standups ("출근했어", "오늘 뭐 할까", "회의 정리해줘", "진행 기록", "퇴근할게") outside a specific code repository, route to the \`hey-mgmt\` desk at \`${root}\`:`,
    `- Read \`${root}/AGENTS.md\` and \`${root}/skills/desk-daily/SKILL.md\`.`,
    `- Apply always-on passive skills from \`${root}/skills/\` (\`where-am-i\`, \`explanatory-integrity\`, \`tacit-distill\`, \`upstream-questions\`, \`update-task-tree\`) on substantive desk turns.`,
    `- Run CLI commands via \`"${root}/scripts/mgmt-sync.sh" run <subcommand>\` (or \`HEY_REPO_ROOT="${root}" "${root}/hey" <subcommand>\`).`,
    `- Sync \`content/\` and \`workspace/\` updates via \`"${root}/scripts/mgmt-sync.sh" push --message "<summary>" --paths <changed-paths>\`.`,
    GLOBAL_DESK_END,
  ].join('\n');
}

export function inspectGlobalAgentLinks(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const map = getGlobalLinkTargetMap(options.homeDir);
  const blockPattern = new RegExp(`${GLOBAL_DESK_START}[\\s\\S]*?${GLOBAL_DESK_END}`);
  return GLOBAL_LINK_TARGETS.map((target) => {
    const { dir, file } = map[target];
    const dirExists = existsSync(dir);
    const fileExists = existsSync(file);
    let linked = false;
    let linkedToThisDesk = false;
    if (fileExists) {
      const content = readFileSync(file, 'utf8');
      const match = content.match(blockPattern);
      if (match) {
        linked = true;
        linkedToThisDesk = match[0].includes(root);
      }
    }
    return {
      target,
      file,
      dir_exists: dirExists,
      file_exists: fileExists,
      linked,
      linked_to_this_desk: linkedToThisDesk,
    };
  });
}

export function configureGlobalAgentLinks(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const homeDir = options.homeDir;
  const remove = Boolean(options.remove);
  const map = getGlobalLinkTargetMap(homeDir);
  const current = inspectGlobalAgentLinks(root, { homeDir });

  let selectedTargets;
  if (options.targets && String(options.targets).trim() !== '' && String(options.targets).trim().toLowerCase() !== 'auto') {
    const rawList = Array.isArray(options.targets)
      ? options.targets
      : String(options.targets)
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean);
    if (rawList.includes('all')) {
      selectedTargets = [...GLOBAL_LINK_TARGETS];
    } else {
      for (const t of rawList) {
        if (!GLOBAL_LINK_TARGETS.includes(t)) {
          throw new Error(`Invalid global-link target '${t}'. Valid: ${GLOBAL_LINK_TARGETS.join(', ')}, all.`);
        }
      }
      selectedTargets = [...new Set(rawList)];
    }
  } else if (remove) {
    selectedTargets = current.filter((item) => item.file_exists && item.linked).map((item) => item.target);
  } else {
    const detected = current.filter((item) => item.dir_exists || item.file_exists).map((item) => item.target);
    selectedTargets = detected.length > 0 ? detected : ['claude', 'codex'];
  }

  const blockPattern = new RegExp(`\\n?${GLOBAL_DESK_START}[\\s\\S]*?${GLOBAL_DESK_END}\\n?`, 'g');
  const blockText = renderGlobalDeskBlock(root);
  const updatedFiles = [];

  for (const target of selectedTargets) {
    const { dir, file } = map[target];
    if (remove) {
      if (!existsSync(file)) continue;
      const before = readFileSync(file, 'utf8');
      if (!before.includes(GLOBAL_DESK_START)) continue;
      const stripped = before.replace(blockPattern, '\n').replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n');
      writeFileSync(file, stripped ? `${stripped.trimEnd()}\n` : '', 'utf8');
      updatedFiles.push(file);
      continue;
    }

    mkdirSync(dir, { recursive: true });
    const existing = existsSync(file) ? readFileSync(file, 'utf8') : '';
    let next;
    if (existing.includes(GLOBAL_DESK_START) && existing.includes(GLOBAL_DESK_END)) {
      next = existing.replace(new RegExp(`${GLOBAL_DESK_START}[\\s\\S]*?${GLOBAL_DESK_END}`), blockText);
    } else if (existing.trim()) {
      next = `${existing.trimEnd()}\n\n${blockText}\n`;
    } else {
      next = `${blockText}\n`;
    }
    writeFileSync(file, next, 'utf8');
    updatedFiles.push(file);
  }

  return {
    ok: true,
    action: remove ? 'removed' : 'applied',
    repo_root: root,
    targets: selectedTargets,
    updated_files: updatedFiles,
    status: inspectGlobalAgentLinks(root, { homeDir }),
  };
}

function runGitStrict(repoRoot, args) {
  return execFileSync('git', ['-C', repoRoot, ...args], {
    cwd: repoRoot,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
}

export function rehomeGitRemotes(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!existsSync(resolve(root, '.git'))) {
    throw new Error(`Not a git repository: ${root}`);
  }

  const originTarget = options.origin ? String(options.origin).trim() : '';
  const createGh = options.createGh ? String(options.createGh).trim() : '';
  const localOnly = Boolean(options.localOnly);
  const upstreamName = String(options.upstreamName ?? 'upstream').trim() || 'upstream';
  const visibility = String(options.visibility ?? 'private').trim().toLowerCase();

  const chosenCount = [Boolean(originTarget), localOnly, Boolean(createGh)].filter(Boolean).length;
  if (chosenCount > 1) {
    throw new Error('Specify only one of --origin, --local-only, or --create-gh.');
  }
  if (createGh && !['private', 'public'].includes(visibility)) {
    throw new Error(`Invalid --visibility '${visibility}'. Valid: private, public.`);
  }
  if (createGh && visibility === 'public' && !options.allowPublic) {
    throw new Error('Team and personal desks must be private by default. Pass --allow-public explicitly only if public visibility is intentional.');
  }

  const before = inspectGitRemotes(root);
  if (before.origin_is_upstream_template) {
    const existingUpstream = runProbe('git', ['-C', root, 'remote', 'get-url', upstreamName], root);
    if (!existingUpstream.ok) {
      runGitStrict(root, ['remote', 'rename', 'origin', upstreamName]);
    } else {
      runGitStrict(root, ['remote', 'set-url', upstreamName, before.origin_url]);
      runGitStrict(root, ['remote', 'remove', 'origin']);
    }
  }

  const afterRenameUpstream = runProbe('git', ['-C', root, 'remote', 'get-url', upstreamName], root);
  if (afterRenameUpstream.ok) {
    runGitStrict(root, ['config', `remote.${upstreamName}.pushurl`, 'DISABLED']);
  }

  let mode = 'unchanged';
  if (localOnly) {
    const curOrigin = runProbe('git', ['-C', root, 'remote', 'get-url', 'origin'], root);
    if (curOrigin.ok) {
      runGitStrict(root, ['remote', 'remove', 'origin']);
    }
    mode = 'local-only';
  } else if (createGh) {
    const curOrigin = runProbe('git', ['-C', root, 'remote', 'get-url', 'origin'], root);
    if (curOrigin.ok) {
      runGitStrict(root, ['remote', 'remove', 'origin']);
    }
    execFileSync(
      'gh',
      ['repo', 'create', createGh, `--${visibility}`, '--source', root, '--remote', 'origin'],
      { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    );
    mode = 'created-gh';
  } else if (originTarget) {
    const curOrigin = runProbe('git', ['-C', root, 'remote', 'get-url', 'origin'], root);
    if (curOrigin.ok) {
      runGitStrict(root, ['remote', 'set-url', 'origin', originTarget]);
    } else {
      runGitStrict(root, ['remote', 'add', 'origin', originTarget]);
    }
    mode = 'custom-origin';
  }

  updateWizardState(root, { completeStages: [1], wizardActive: true });

  return {
    ok: true,
    mode,
    upstream_name: upstreamName,
    remotes: inspectGitRemotes(root),
    teammate_join_prompt: buildTeammateJoinPrompts(root),
    bridge_prompt: buildCrossRepoBridgePrompts(root),
  };
}

export function buildSetupWizardSpec(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const status = inspectSetupStatus(root, {
    scanParent: options.scanParent !== false,
    skipRemoteCheck: options.skipRemoteCheck !== false,
  });
  const siblingNames = status.sibling_git_repos.map((r) => r.name);
  const existingAreas = status.areas.map((a) => a.name);
  const entryMode = status.mode_recommendation;

  const stages = [
      {
        stage: 1,
        id: 'clone-and-rehome',
        title: 'Workspace Placement, Clone & Git Remote Re-homing',
        plain_title_ko: '업무 공간 만들기 & 온라인 공유(GitHub) 연결',
        plain_title_en: 'Workspace Setup & GitHub Team Sharing',
        fields: [
          { key: 'folder_name', default: basename(status.repo_root), note: 'Recommended: <team>-mgmt or personal-mgmt' },
          { key: 'origin_target', default: status.git.needs_rehome ? 'local-only (or new private GitHub repo)' : (status.git.origin_url || 'local-only'), note: 'Never push team data to jyterencekim/hey-mgmt' },
          { key: 'initial_teammates', default: 'none', note: 'Optional csv of member:role pairs' },
        ],
        plain_fields: [
          { key: 'sharing_mode', label_ko: '사용 및 공유 방식', default_ko: status.tools.gh?.authenticated ? '새 비공개 GitHub 팀 공간 만들기 (권장)' : '내 컴퓨터에서 먼저 시작하기 (나중에 GitHub 연결 가능)', options_ko: 'GitHub 팀 공유 공간 만들기(웹 로그인) | 팀 공유 링크 연결 | 내 컴퓨터에서 혼자 시작' },
          { key: 'folder_name', label_ko: '업무 폴더 이름', default_ko: basename(status.repo_root), options_ko: '예: my-work, marketing-team' },
          { key: 'initial_teammates', label_ko: '함께 쓸 팀원 (선택)', default_ko: '없음 (나중에 추가 가능)', options_ko: '예: 지민(기획), 현우(운영)' },
        ],
        commands: [
          './hey setup github-auth --complete --json',
          './hey setup rehome --origin <team-git-url> | --create-gh <org/repo> --visibility private | --local-only --json',
        ],
      },
      {
        stage: 2,
        id: 'identity-and-taxonomy',
        title: 'Identity, Taxonomy & Sibling Repos',
        plain_title_ko: '내 프로필 · 변경 이력 기록자 · 업무 분야',
        plain_title_en: 'Your Profile, Author Identity & Work Areas',
        fields: [
          { key: 'member', default: status.env.member || null, note: 'Lowercase member ID (required)' },
          { key: 'language', default: status.env.language || 'ko', note: 'en, ko, ja, zh, ...' },
          { key: 'tone', default: status.env.tone || 'balanced', note: 'concise | balanced | coaching' },
          { key: 'tz', default: status.env.timezone || status.detected_timezone || 'UTC', note: 'IANA timezone' },
          { key: 'disclosure', default: DEFAULT_DISCLOSURE_MODE, note: 'ask-sensitive (default: ask & permit case-by-case for sensitive/confidential items) | outcomes-only | open' },
          { key: 'git_author', default: status.tools.git.identity_configured ? `${status.tools.git.user_name} <${status.tools.git.user_email}>` : 'auto-set locally', note: 'Prevents commit author errors for first-time Git users' },
          { key: 'areas', default: existingAreas.join(','), note: 'Work areas (init mode)' },
          { key: 'prune_starters', default: entryMode === 'init', note: 'Remove starter lead/member fixtures on new desk' },
          { key: 'sync_repos_vocab', default: entryMode === 'init', note: `Register ${siblingNames.length} sibling repo(s)` },
        ],
        plain_fields: [
          { key: 'member', label_ko: '내 호칭 / 짧은 영문 ID', default_ko: status.env.member || '직접 입력 (예: jimin)', options_ko: '영문 소문자 ID 자동 추천' },
          { key: 'git_author', label_ko: '문서 변경 기록자 이름·이메일', default_ko: status.tools.git.identity_configured ? `${status.tools.git.user_name} <${status.tools.git.user_email}>` : '내 이름과 기본 이메일로 자동 설정', options_ko: '변경 이력에 표시될 이름과 이메일' },
          { key: 'language_and_tone', label_ko: '대화 언어 & AI 말투', default_ko: `${status.env.language || 'ko'} · 균형 잡힌 비서 톤`, options_ko: '핵심만 짧게 | 균형 잡힌 비서 톤 | 친절한 코칭 톤' },
          { key: 'disclosure', label_ko: '공용 문서함 공개 기준', default_ko: '민감·기밀 사안은 건별로 먼저 묻고 허용 (권장 기본값)', options_ko: '민감·기밀은 건별 확인 후 공개(기본) | 업무 결과만 공개(대화·질문 비공개) | 업무 맥락 전체 공개' },
          { key: 'tz', label_ko: '시간대', default_ko: status.env.timezone || status.detected_timezone || 'UTC', options_ko: '컴퓨터 시간 자동 감지' },
          { key: 'areas', label_ko: '주요 업무 분야', default_ko: existingAreas.join(', '), options_ko: '예: 기획, 운영, 마케팅 (예시 문서는 자동 정리)' },
        ],
        commands: [`./hey setup apply --mode ${entryMode} --member <id> --lang <lang> --tone <tone> --tz "<iana>" --disclosure <ask-sensitive|outcomes-only|open>${entryMode === 'init' ? ' --areas "<csv>" --prune-starters --sync-repos-vocab' : ''} --json`],
      },
      {
        stage: 3,
        id: 'search-and-connectors',
        title: 'Semantic Search (qmd) & External Ingestion Connectors',
        plain_title_ko: '평소 쓰는 업무 도구 연결 (선택)',
        plain_title_en: 'Connect Everyday Work Tools (Optional)',
        fields: [
          { key: 'enable_qmd', default: false, note: 'Optional ~318MB one-time embedding model' },
          { key: 'connectors', default: 'skip', note: 'GitHub, Slack, Drive, Notion, Gmail, Confluence (agent-mcp or api-token)' },
        ],
        plain_fields: [
          { key: 'connectors', label_ko: '연결할 업무 도구', default_ko: '지금은 건너뛰기 (언제든 추가 가능)', options_ko: 'Slack · Google Drive · Notion · Gmail · Confluence' },
          { key: 'enable_qmd', label_ko: '긴 문서 의미 검색 켜기', default_ko: '나중에 필요할 때 켜기', options_ko: '지금 켜기 (문서가 많아졌을 때 뜻으로 검색)' },
        ],
        commands: [
          './hey connector status --json',
          './hey connector secret <source> --web --json',
          './hey upgrade --with-optional',
          './hey setup wizard --complete-stage 3 --json   # or --skip-stage 3 --json',
        ],
      },
      {
        stage: 4,
        id: 'cron-and-bridge',
        title: 'Scheduling Topology & Cross-Repo Bridge Wiring',
        plain_title_ko: '아침·저녁 자동 정리 시간표',
        plain_title_en: 'Automatic Daily Prep Schedule',
        fields: [
          { key: 'schedule_mode', default: 'session-start-catchup', note: 'session-start-catchup | agent-managed-cron | shared-runner-later' },
          { key: 'global_desk_link', default: true, note: 'Optional global agent pointer (~/.claude, ~/.codex, ~/.gemini) for folder-free chat' },
          { key: 'wire_cross_repo_bridge', default: siblingNames.length > 0, show_in_plain_mode: siblingNames.length > 0, note: `Targets: ${siblingNames.join(', ') || '(none)'}` },
        ],
        plain_fields: [
          { key: 'schedule_mode', label_ko: '자동 정리 방식', default_ko: '앱을 켤 때마다 밀린 내용 자동 정리', options_ko: '앱 켤 때 자동 정리 | 매일 아침·저녁 정해진 시간 자동 준비' },
          { key: 'global_desk_link', label_ko: '폴더 선택 없이 바로 대화 연결', default_ko: '켜기 (권장 — 아무 화면에서 앱만 켜도 업무 공간 자동 연결)', options_ko: '켜기 | 끄기 (전용 폴더 창에서만 사용)' },
          ...(siblingNames.length > 0
            ? [{ key: 'wire_cross_repo_bridge', label_ko: '주변 작업 폴더 연동', default_ko: `${siblingNames.join(', ')} 연결하기`, options_ko: '연결 | 건너뛰기' }]
            : []),
        ],
        commands: [
          './hey cron render --job all --member $MEMBER --json',
          './hey setup global-link --apply --json',
          './scripts/mgmt-sync.sh prompt --json',
          './hey setup wizard --complete-stage 4 --json',
        ],
      },
      {
        stage: 5,
        id: 'verify-and-handoff',
        title: 'Validation, Initial Commit/Push & Team Hand-off Card',
        plain_title_ko: '준비 완료 확인 & 첫 업무 시작',
        plain_title_en: 'Ready Check & First Day Start',
        fields: [
          { key: 'validate_with_kg', default: true, note: 'Verify 0 validation/KG hard errors' },
          { key: 'open_first_desk', default: true, note: 'Run ./hey loop digest --member $MEMBER --record' },
        ],
        plain_fields: [
          { key: 'verify_ready', label_ko: '최종 점검', default_ko: '문서 형식 점검 및 오늘 브리핑 열기', options_ko: '자동 확인' },
        ],
        commands: [
          './hey validate --with-kg',
          './hey setup wizard --complete-stage 5 --json',
          './hey loop digest --member $MEMBER --record',
        ],
      },
    ];

  const persisted = loadWizardState(root);
  const persistedCompleted = new Set(persisted.completed_stages);
  const persistedSkipped = new Set(persisted.skipped_stages);
  const legacyDay2Complete =
    !persisted.exists &&
    !status.needs_bootstrap &&
    (Boolean(status.initialized_marker) || hasActiveMemberLogActivity(root, status.env.member));

  let completedSet;
  let skippedSet;
  if (legacyDay2Complete) {
    completedSet = new Set(WIZARD_STAGE_NUMBERS);
    skippedSet = new Set();
  } else {
    completedSet = new Set(persistedCompleted);
    skippedSet = new Set(persistedSkipped);
    const stage1Done =
      completedSet.has(1) ||
      entryMode === 'join' ||
      Boolean(status.git.upstream_url && !status.git.needs_rehome) ||
      !status.needs_bootstrap;
    if (stage1Done) {
      completedSet.add(1);
      skippedSet.delete(1);
    }
    if (completedSet.has(2) || !status.needs_bootstrap) {
      completedSet.add(2);
      skippedSet.delete(2);
    }
  }

  const completed_stages = [...completedSet].sort((a, b) => a - b);
  const skipped_stages = [...skippedSet].filter((n) => !completedSet.has(n)).sort((a, b) => a - b);
  const doneSet = new Set([...completed_stages, ...skipped_stages]);
  const pending_stages = WIZARD_STAGE_NUMBERS.filter((n) => !doneSet.has(n));
  const is_complete = pending_stages.length === 0;
  const next_stage_number = pending_stages[0] ?? null;
  const next_stage = next_stage_number ? stages.find((s) => s.stage === next_stage_number) ?? null : null;
  const day2_mode = is_complete && !status.needs_bootstrap;
  const resume_hint = day2_mode
    ? 'Setup complete (day2_mode=true). Exit BOOTSTRAP.md immediately and follow AGENTS.md.'
    : `Present [Stage ${next_stage_number}/5] (${next_stage?.id}) and advance via CLI.`;

  return {
    wizard_version: 3,
    canonical_template_url: UPSTREAM_TEMPLATE_URL,
    entry_mode: entryMode,
    state: {
      team_initialized: Boolean(status.team_setup || !status.is_starter_state),
      completed_stages,
      skipped_stages,
      pending_stages,
      is_complete,
      day2_mode,
      next_stage_number,
      next_stage,
      resume_hint,
    },
    experience_modes: {
      default: 'plain',
      supported: ['plain', 'developer'],
      plain_jargon_ban: [
        'clone',
        'origin',
        'upstream',
        'rehome',
        'IANA',
        'fixture',
        'prune',
        'qmd',
        'agent-mcp',
        'api-token',
        'cron',
        'topology',
      ],
    },
    preflight: {
      repo_root: status.repo_root,
      folder_name: basename(status.repo_root),
      sync_mode: status.git.sync_mode,
      git_identity_configured: status.tools.git.identity_configured,
      needs_bootstrap: status.needs_bootstrap,
      is_starter_state: status.is_starter_state,
      needs_rehome: status.git.needs_rehome,
      detected_timezone: status.detected_timezone,
      tools: status.tools,
      sibling_git_repos: siblingNames,
    },
    card_format: {
      one_stage_per_turn: true,
      header: '[Stage N/5] <Title>',
      table_columns: ['#', 'Field', 'Detected/Default', 'Options / Notes'],
      default_shortcut: 'Reply "default" (or "기본값") to accept all detected defaults.',
    },
    stages: options.nextOnly ? (next_stage ? [next_stage] : []) : stages,
  };
}

function readYamlHeaderComments(filePath) {
  if (!existsSync(filePath)) return '';
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  const comments = [];
  for (const line of lines) {
    if (line.trim().startsWith('#')) {
      comments.push(line);
    } else {
      break;
    }
  }
  return comments.length > 0 ? `${comments.join('\n')}\n` : '';
}

function updateMembersVocab(repoRoot, { member, role, tone, pruneStarters, mode = 'join' }) {
  const path = resolve(repoRoot, 'content', 'vocab', 'members.yml');
  const header = readYamlHeaderComments(path);
  const data = existsSync(path) ? (parseYaml(readFileSync(path, 'utf8')) ?? {}) : {};
  const members = Array.isArray(data.members) ? [...data.members] : [];

  const filtered = pruneStarters
    ? members.filter((entry) => entry && (!STARTER_MEMBERS.has(entry.name) || entry.name === member))
    : members;

  const existingIdx = filtered.findIndex((entry) => entry?.name === member);
  const nextEntry = {
    ...(existingIdx >= 0 ? filtered[existingIdx] : {}),
    name: member,
    role: role || filtered[existingIdx]?.role || 'member',
    interaction_preference: tone,
  };

  if (existingIdx >= 0) {
    filtered[existingIdx] = nextEntry;
  } else {
    const systemIdx = filtered.findIndex((entry) => isSystemOrExternalMember(entry));
    if (systemIdx >= 0) {
      filtered.splice(systemIdx, 0, nextEntry);
    } else {
      filtered.push(nextEntry);
    }
  }

  const nextAliases = (data.aliases && typeof data.aliases === 'object' && !Array.isArray(data.aliases))
    ? { ...data.aliases }
    : {};
  const systemTarget = nextAliases.system || resolveSystemMember(repoRoot);
  if (mode === 'init') {
    nextAliases.system = systemTarget;
    nextAliases.curator = (!nextAliases.curator || STARTER_MEMBERS.has(nextAliases.curator)) ? systemTarget : nextAliases.curator;
    nextAliases.lead = (!nextAliases.lead || STARTER_MEMBERS.has(nextAliases.lead)) ? member : nextAliases.lead;
    nextAliases.operator = (!nextAliases.operator || STARTER_MEMBERS.has(nextAliases.operator)) ? member : nextAliases.operator;
  }
  if (Object.keys(nextAliases).length > 0) {
    data.aliases = nextAliases;
  }

  data.interaction_preference_default = data.interaction_preference_default || 'balanced';
  data.members = filtered;

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${header}${stringifyYaml(data)}`, 'utf8');
  return path;
}

function updateAreasVocab(repoRoot, areasInput) {
  const list = Array.isArray(areasInput)
    ? areasInput
    : String(areasInput ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  if (list.length === 0) return null;

  const contentRoot = resolve(repoRoot, 'content');
  const inUseAreas = new Set();
  for (const filePath of walkMarkdownUnder(contentRoot)) {
    try {
      const artifact = parseArtifact(filePath, contentRoot);
      const area = artifact?.frontmatter?.area;
      if (typeof area === 'string' && area.trim()) {
        inUseAreas.add(area.trim());
      }
    } catch { /* ignore unreadable/non-artifact markdown */ }
  }

  const combined = [...list, ...inUseAreas, 'Team'];
  const path = resolve(repoRoot, 'content', 'vocab', 'areas.yml');
  const existing = readAreasVocab(repoRoot);
  const existingByName = new Map(existing.map((area) => [area.name, area]));

  const nextAreas = [...new Set(combined)].map((name) => {
    const prev = existingByName.get(name);
    if (prev) return prev;
    return {
      name,
      description: name === 'Team'
        ? 'Team operating system (hey-mgmt), workflows, playbooks, and ceremonies'
        : `${name} domain work and deliverables`,
    };
  });

  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, stringifyYaml({ areas: nextAreas }), 'utf8');
  return path;
}

function walkMarkdownUnder(dir, bucket = []) {
  if (!existsSync(dir)) return bucket;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      walkMarkdownUnder(full, bucket);
    } else if (entry.isFile() && entry.name.endsWith('.md')) {
      bucket.push(full);
    }
  }
  return bucket;
}

function capitalize(name) {
  return name ? `${name.charAt(0).toUpperCase()}${name.slice(1)}` : '';
}

function reassignStarterReferences(repoRoot, member) {
  const contentRoot = resolve(repoRoot, 'content');
  const updatedArtifacts = [];
  const rewriteList = (list) => {
    const next = list.map((entry) => (STARTER_MEMBERS.has(entry) && entry !== member ? member : entry));
    return [...new Set(next)];
  };

  for (const folder of ['goals', 'initiatives', 'tasks', 'decisions', 'playbooks', 'notes', 'meetings']) {
    for (const filePath of walkMarkdownUnder(resolve(contentRoot, folder))) {
      const artifact = parseArtifact(filePath, contentRoot);
      const fm = { ...artifact.frontmatter };
      let changed = false;

      if (STARTER_MEMBERS.has(fm.owner) && fm.owner !== member) {
        fm.owner = member;
        changed = true;
      }
      if (STARTER_MEMBERS.has(fm.author) && fm.author !== member) {
        fm.author = member;
        changed = true;
      }
      for (const field of ['owners', 'watchers', 'attendees']) {
        if (Array.isArray(fm[field])) {
          const nextList = rewriteList(fm[field]);
          if (JSON.stringify(nextList) !== JSON.stringify(fm[field])) {
            fm[field] = nextList;
            changed = true;
          }
        }
      }

      if (changed) {
        writeArtifact(filePath, fm, `${artifact.body}\n`);
        updatedArtifacts.push(artifact.relativePath);
      }
    }
  }

  const extPolicyPath = resolve(contentRoot, 'policies', 'external-activity.yml');
  if (existsSync(extPolicyPath)) {
    const policy = parseYaml(readFileSync(extPolicyPath, 'utf8')) ?? {};
    if (policy.approval && STARTER_MEMBERS.has(policy.approval.artifact_owner_fallback)) {
      policy.approval.artifact_owner_fallback = member;
    }
    if (policy.logging && STARTER_MEMBERS.has(policy.logging.fallback_workspace)) {
      policy.logging.fallback_workspace = member;
    }
    writeFileSync(extPolicyPath, stringifyYaml(policy), 'utf8');
  }

  const meetingPolicyPath = resolve(contentRoot, 'policies', 'meeting-ingestion.yml');
  if (existsSync(meetingPolicyPath)) {
    const meeting = parseYaml(readFileSync(meetingPolicyPath, 'utf8')) ?? {};
    if (meeting.defaults && STARTER_MEMBERS.has(meeting.defaults.default_owner)) {
      meeting.defaults.default_owner = member;
    }
    if (meeting.members && typeof meeting.members === 'object') {
      const nextMembers = {};
      for (const [k, v] of Object.entries(meeting.members)) {
        if (STARTER_MEMBERS.has(k) && k !== member) continue;
        nextMembers[k] = v;
      }
      if (!nextMembers[member]) {
        nextMembers[member] = { gmail_addresses: [], notion_people: [capitalize(member)] };
      }
      meeting.members = nextMembers;
    }
    writeFileSync(meetingPolicyPath, stringifyYaml(meeting), 'utf8');
  }

  const sysCfgPath = resolveSystemWorkspaceDir(repoRoot, 'config', 'external-activity.yml');
  if (existsSync(sysCfgPath)) {
    const cfg = parseYaml(readFileSync(sysCfgPath, 'utf8')) ?? {};
    if (cfg.collector && Array.isArray(cfg.collector.dm_allowlist)) {
      const cleaned = cfg.collector.dm_allowlist.filter((n) => !STARTER_MEMBERS.has(n) || n === member);
      if (!cleaned.includes(member)) cleaned.unshift(member);
      cfg.collector.dm_allowlist = cleaned;
    }
    if (cfg.approval && STARTER_MEMBERS.has(cfg.approval.default_approver)) {
      cfg.approval.default_approver = member;
    }
    if (cfg.members && typeof cfg.members === 'object') {
      const nextMembers = {};
      for (const [k, v] of Object.entries(cfg.members)) {
        if (STARTER_MEMBERS.has(k) && k !== member) continue;
        nextMembers[k] = v;
      }
      if (!nextMembers[member]) {
        nextMembers[member] = {
          slack_user_id: '',
          slack_dm_id: '',
          confluence_names: [capitalize(member)],
          drive_emails: [],
          github_login: '',
        };
      }
      cfg.members = nextMembers;
    }
    writeFileSync(sysCfgPath, stringifyYaml(cfg), 'utf8');
  }

  for (const starter of STARTER_MEMBERS) {
    if (starter === member) continue;
    const starterDir = resolve(repoRoot, 'workspace', starter);
    if (existsSync(starterDir)) {
      rmSync(starterDir, { recursive: true, force: true });
    }
  }

  const skillsDir = resolve(repoRoot, 'skills');
  if (existsSync(skillsDir)) {
    for (const filePath of walkMarkdownUnder(skillsDir)) {
      if (basename(filePath) !== 'SKILL.md') continue;
      const raw = readFileSync(filePath, 'utf8');
      const m = raw.match(/^(---\r?\n)([\s\S]*?)(\r?\n---)/);
      if (!m) continue;
      let changed = false;
      const nextFm = m[2].replace(/^owner:\s*(.+)$/m, (line, val) => {
        const clean = val.trim().replace(/^['"]|['"]$/g, '');
        if (STARTER_MEMBERS.has(clean) && clean !== member) {
          changed = true;
          return `owner: ${member}`;
        }
        return line;
      });
      if (changed) {
        writeFileSync(filePath, `${m[1]}${nextFm}${m[3]}${raw.slice(m[0].length)}`, 'utf8');
      }
    }
  }

  return updatedArtifacts;
}

function scaffoldMemberWorkspace(
  repoRoot,
  {
    member,
    role,
    disclosure = DEFAULT_DISCLOSURE_MODE,
    explicitDisclosure = false,
    scanSiblings,
  },
) {
  const wsRoot = resolve(repoRoot, 'workspace', member);
  const dirs = [
    wsRoot,
    resolve(wsRoot, 'logs'),
    resolve(wsRoot, 'inbox', 'open'),
    resolve(wsRoot, 'inbox', 'read'),
    resolve(wsRoot, 'inbox', 'promoted'),
    resolve(wsRoot, 'memory'),
    resolve(wsRoot, 'ideas'),
  ];
  for (const dir of dirs) mkdirSync(dir, { recursive: true });

  const writeIfMissing = (path, content) => {
    if (!existsSync(path)) {
      writeFileSync(path, content, 'utf8');
      return true;
    }
    return false;
  };

  const created = [];
  const label = capitalize(member);

  if (
    writeIfMissing(
      resolve(wsRoot, 'README.md'),
      `# ${label} — Workspace\n\nPersonal workspace for \`${member}\`. Artifacts here use the same frontmatter schema as \`content/\` and auto-set \`owner: ${member}\`.\n\n## Structure\n\n- \`profile.md\` — Role, domains, and repository ownership\n- \`inbox/\` — Raw intake items (\`./hey inbox list --workspace ${member}\`)\n- \`logs/\` — Daily worklogs (\`YYYY-MM-DD.md\`)\n- \`ideas/\` — Raw ideas awaiting promotion\n- \`memory/\` — Persistent context notes\n`,
    )
  ) {
    created.push(`workspace/${member}/README.md`);
  }

  const profilePath = resolve(wsRoot, 'profile.md');
  if (
    writeIfMissing(
      profilePath,
      `# ${label}\n\n## Role\n\n${role || 'Team Member'}\n\n## Domains\n\n- Add your primary product/engineering areas here\n\n${renderDisclosureSection(disclosure)}\n\n## Repos\n\n| Repo | Role |\n| ---- | ---- |\n| ${basename(repoRoot)} | Owner |\n`,
    )
  ) {
    created.push(`workspace/${member}/profile.md`);
  } else if (explicitDisclosure) {
    const existingProfile = readFileSync(profilePath, 'utf8');
    const updatedProfile = upsertDisclosureInProfile(existingProfile, disclosure);
    if (updatedProfile !== existingProfile) {
      writeFileSync(profilePath, updatedProfile, 'utf8');
    }
  }

  if (
    writeIfMissing(
      resolve(wsRoot, 'memory', 'MEMORY.md'),
      `# Memory — ${label}\n\nDurable personal context and working preferences for ${label}.\n`,
    )
  ) {
    created.push(`workspace/${member}/memory/MEMORY.md`);
  }

  if (
    writeIfMissing(
      resolve(wsRoot, 'ideas', 'README.md'),
      `# Ideas\n\nPersonal capture space for concerns, ideas, observations, and positions.\n\n## Ontology\n\nEach file: \`YYYY-MM-DD-[kind]-slug.md\` with frontmatter (\`id: note_YYYY-MM-DD-slug\`, \`type: note\`, \`status: active | done | archived\`, \`x_kind: concern | idea | observation | position\`).\n`,
    )
  ) {
    created.push(`workspace/${member}/ideas/README.md`);
  }

  const reposYmlPath = resolve(wsRoot, 'repos.yml');
  if (scanSiblings !== false && !existsSync(reposYmlPath)) {
    const siblings = scanSiblingGitRepos(repoRoot);
    const repoEntries = [
      { name: basename(repoRoot), path: repoRoot },
      ...siblings.map((s) => ({ name: s.name, path: s.path })),
    ];
    writeFileSync(
      reposYmlPath,
      `# Auto-discovered local repository clones for ${member}\n${stringifyYaml({ repos: repoEntries })}`,
      'utf8',
    );
    created.push(`workspace/${member}/repos.yml`);
  }

  return { workspace_dir: `workspace/${member}`, created_files: created };
}

function updateTimezonePolicies(repoRoot, timezone) {
  const extPolicyPath = resolve(repoRoot, 'content', 'policies', 'external-activity.yml');
  if (existsSync(extPolicyPath)) {
    const policy = parseYaml(readFileSync(extPolicyPath, 'utf8')) ?? {};
    policy.digest = { ...(policy.digest ?? {}), timezone };
    writeFileSync(extPolicyPath, stringifyYaml(policy), 'utf8');
  }

  const meetingPolicyPath = resolve(repoRoot, 'content', 'policies', 'meeting-ingestion.yml');
  if (existsSync(meetingPolicyPath)) {
    const meeting = parseYaml(readFileSync(meetingPolicyPath, 'utf8')) ?? {};
    meeting.defaults = { ...(meeting.defaults ?? {}), timezone };
    writeFileSync(meetingPolicyPath, stringifyYaml(meeting), 'utf8');
  }

  const sysCfgPath = resolveSystemWorkspaceDir(repoRoot, 'config', 'external-activity.yml');
  if (existsSync(sysCfgPath)) {
    const cfg = parseYaml(readFileSync(sysCfgPath, 'utf8')) ?? {};
    cfg.digest = { ...(cfg.digest ?? {}), timezone };
    if (cfg.inbox && typeof cfg.inbox === 'object') {
      cfg.inbox = { ...cfg.inbox, timezone };
    }
    writeFileSync(sysCfgPath, stringifyYaml(cfg), 'utf8');
  }
}

function extractOrgFromRemote(remote) {
  if (!remote || typeof remote !== 'string') return 'local';
  const trimmed = remote.trim();
  const scpMatch = trimmed.match(/^[^@]+@[^:]+:([^/]+)\/[^/]+$/);
  if (scpMatch?.[1]) return scpMatch[1];
  try {
    const url = new URL(trimmed);
    const parts = url.pathname.split('/').filter(Boolean);
    if (url.protocol !== 'file:' && parts.length >= 2) {
      return parts[parts.length - 2];
    }
  } catch { /* ignore */ }
  return 'local';
}

function orgUrlFromRemote(remote, orgId) {
  if (!remote || orgId === 'local') return null;
  const trimmed = remote.trim();
  const scpMatch = trimmed.match(/^[^@]+@([^:]+):([^/]+)\/[^/]+$/);
  if (scpMatch?.[1]) return `https://${scpMatch[1]}/${orgId}`;
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return `${url.origin}/${orgId}`;
    }
  } catch { /* ignore */ }
  return null;
}

function syncReposVocab(repoRoot, { scanSiblings = true } = {}) {
  const path = resolve(repoRoot, 'content', 'vocab', 'repos.yml');
  if (!existsSync(path)) return false;

  const header = readYamlHeaderComments(path);
  const data = parseYaml(readFileSync(path, 'utf8')) ?? {};
  const orgs = Array.isArray(data.orgs) ? [...data.orgs] : [];
  let repos = Array.isArray(data.repos) ? [...data.repos] : [];
  const situations = Array.isArray(data.situations) ? [...data.situations] : [];

  const ensureOrg = (orgId, remote) => {
    if (!orgId) return;
    if (orgs.some((o) => o?.id === orgId)) return;
    orgs.push({
      id: orgId,
      relationship: orgId === 'local' ? 'local' : 'primary',
      url: orgUrlFromRemote(remote, orgId),
      default_access: 'read-write',
    });
  };

  const selfName = basename(repoRoot);
  const selfRemoteProbe = existsSync(resolve(repoRoot, '.git'))
    ? runProbe('git', ['-C', repoRoot, 'config', '--get', 'remote.origin.url'], repoRoot)
    : { ok: false, output: '' };
  const rawSelfRemote = selfRemoteProbe.ok && selfRemoteProbe.output ? selfRemoteProbe.output : null;
  const selfRemote = rawSelfRemote && isUpstreamTemplateRemote(rawSelfRemote) && selfName !== 'hey-mgmt'
    ? null
    : rawSelfRemote;

  const selfIdx = repos.findIndex((r) => r?.name === selfName || r?.name === 'hey-mgmt');
  const prevSelf = selfIdx >= 0 ? repos[selfIdx] : null;
  const selfOrg = selfRemote ? extractOrgFromRemote(selfRemote) : (prevSelf?.org || 'local');
  ensureOrg(selfOrg, selfRemote);

  const nextSelf = {
    ...(prevSelf ?? {
      status: 'active',
      role: 'management-os',
      access: 'read-write',
      entrypoints: ['AGENTS.md', 'ARCHITECTURE.md', 'content/vocab/repos.yml'],
    }),
    name: selfName,
    org: selfOrg,
    ...(selfRemote ? { remote: selfRemote } : (prevSelf?.remote && selfName === 'hey-mgmt' ? { remote: prevSelf.remote } : {})),
  };
  if (selfIdx >= 0) {
    repos[selfIdx] = nextSelf;
  } else {
    repos.unshift(nextSelf);
  }

  const siblings = scanSiblings ? scanSiblingGitRepos(repoRoot) : [];
  const siblingNames = new Set(siblings.map((s) => s.name));

  for (const sib of siblings) {
    const sibOrg = sib.remote ? extractOrgFromRemote(sib.remote) : 'local';
    ensureOrg(sibOrg, sib.remote);
    const existingIdx = repos.findIndex((r) => r?.name === sib.name);
    if (existingIdx >= 0) {
      repos[existingIdx] = {
        ...repos[existingIdx],
        org: sibOrg,
        ...(sib.remote ? { remote: sib.remote } : {}),
      };
    } else {
      repos.push({
        name: sib.name,
        ...(sib.remote ? { remote: sib.remote } : {}),
        org: sibOrg,
        status: 'active',
        access: 'read-write',
      });
    }
  }

  const PLACEHOLDER_REPOS = new Set([
    'core-service',
    'app-frontend',
    'data-auditor',
    'domain-research',
    'partner-sdk',
    'shared-libs',
  ]);
  const PLACEHOLDER_ORGS = new Set(['your-org', 'partner-org']);
  const prunedNames = new Set();
  repos = repos.filter((r) => {
    if (PLACEHOLDER_REPOS.has(r?.name) && !siblingNames.has(r.name) && r.name !== selfName) {
      prunedNames.add(r.name);
      return false;
    }
    return true;
  });

  const usedOrgs = new Set(repos.map((r) => r?.org).filter(Boolean));
  const nextOrgs = orgs.filter((o) => !PLACEHOLDER_ORGS.has(o?.id) || usedOrgs.has(o.id));

  const nextSituations = [];
  for (const sit of situations) {
    const targets = Array.isArray(sit?.targets)
      ? sit.targets.filter((t) => !prunedNames.has(t?.repo))
      : [];
    if (targets.length === 0) continue;
    nextSituations.push({ ...sit, targets });
  }

  data.orgs = nextOrgs;
  data.repos = repos;
  data.situations = nextSituations;

  writeFileSync(path, `${header}${stringifyYaml(data)}`, 'utf8');

  if (selfName && selfName !== 'hey-mgmt') {
    const contentRoot = resolve(repoRoot, 'content');
    for (const filePath of walkMarkdownUnder(resolve(contentRoot, 'notes', 'dependencies'))) {
      const artifact = parseArtifact(filePath, contentRoot);
      const fm = { ...artifact.frontmatter };
      const contract = fm.x_change_contract;
      if (!contract || typeof contract !== 'object') continue;
      let changed = false;
      if (Array.isArray(contract.triggers?.repos)) {
        const nextRepos = contract.triggers.repos.map((r) => (r === 'hey-mgmt' ? selfName : r));
        if (JSON.stringify(nextRepos) !== JSON.stringify(contract.triggers.repos)) {
          contract.triggers = { ...contract.triggers, repos: nextRepos };
          changed = true;
        }
      }
      if (Array.isArray(contract.obligations)) {
        let obligationsChanged = false;
        const nextObligations = contract.obligations.map((ob) => {
          if (!ob || typeof ob !== 'object') return ob;
          const nextOb = { ...ob };
          if (nextOb.repo === 'hey-mgmt') {
            nextOb.repo = selfName;
            obligationsChanged = true;
          }
          if (Array.isArray(nextOb.repos)) {
            const nextObRepos = nextOb.repos.map((r) => (r === 'hey-mgmt' ? selfName : r));
            if (JSON.stringify(nextObRepos) !== JSON.stringify(nextOb.repos)) {
              nextOb.repos = nextObRepos;
              obligationsChanged = true;
            }
          }
          return nextOb;
        });
        if (obligationsChanged) {
          contract.obligations = nextObligations;
          changed = true;
        }
      }
      if (changed) {
        writeArtifact(filePath, fm, `${artifact.body}\n`);
      }
    }
  }

  return true;
}

export function applySetup(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const member = String(options.member ?? '').trim().toLowerCase();
  const sysNames = listSystemMemberNames(root);
  if (!member || !/^[a-z0-9][a-z0-9_-]*$/.test(member) || sysNames.has(member)) {
    throw new Error(`Invalid member id '${options.member}'. Use lowercase alphanumeric/hyphen/underscore (not team/system/agent).`);
  }

  const rawTone = String(options.tone ?? 'balanced').trim().toLowerCase();
  const tone = TONE_MAP[rawTone];
  if (!tone) {
    throw new Error(`Invalid tone '${options.tone}'. Valid: concise (terse), balanced, coaching (warm).`);
  }

  const lang = String(options.lang ?? 'en').trim().toLowerCase() || 'en';
  const explicitDisclosure = options.disclosure !== undefined && options.disclosure !== null && String(options.disclosure).trim() !== '';
  const disclosure = explicitDisclosure
    ? String(options.disclosure).trim().toLowerCase()
    : DEFAULT_DISCLOSURE_MODE;
  if (!DISCLOSURE_MODES.has(disclosure)) {
    throw new Error(`Invalid disclosure '${options.disclosure}'. Valid: ${[...DISCLOSURE_MODES].join(', ')}.`);
  }
  const before = inspectSetupStatus(root, {
    scanParent: options.scanSiblings !== false,
    skipRemoteCheck: true,
  });

  const mode = options.mode ? String(options.mode).trim().toLowerCase() : before.mode_recommendation;
  if (!['init', 'join'].includes(mode)) {
    throw new Error(`Invalid setup mode '${mode}'. Valid: init, join.`);
  }

  const rawTz = options.tz !== undefined && options.tz !== null && String(options.tz).trim() !== ''
    ? String(options.tz).trim()
    : (mode === 'init'
        ? (before.env.timezone || before.detected_timezone || 'UTC')
        : (before.env.timezone || resolveRepoTimezone(root)));
  if (!isValidTimeZone(rawTz)) {
    throw new Error(`Invalid IANA timezone '${rawTz}'. Example: America/New_York, Europe/London, Asia/Seoul, UTC.`);
  }
  const timezone = rawTz;

  const pruneStarters = mode === 'init' && Boolean(options.pruneStarters);
  const shouldSyncReposVocab = options.syncReposVocab !== undefined
    ? Boolean(options.syncReposVocab)
    : (mode === 'init' && pruneStarters);

  updateMembersVocab(root, {
    member,
    role: options.role ? String(options.role).trim() : null,
    tone,
    pruneStarters,
    mode,
  });

  if (mode === 'init' && options.areas) {
    updateAreasVocab(root, options.areas);
  }

  const reassigned = pruneStarters ? reassignStarterReferences(root, member) : [];
  const prunedEncodedOrphans = [];
  if (pruneStarters && existsSync(resolve(root, 'index', 'kg-encoded'))) {
    try {
      const encodedStatus = scanEncodedStatus(root, {});
      for (const rel of encodedStatus.orphans ?? []) {
        rmSync(resolve(root, rel), { force: true });
        prunedEncodedOrphans.push(rel);
      }
    } catch { /* non-fatal if kg-encoded scan fails during setup */ }
  }

  if (mode === 'init') {
    updateTimezonePolicies(root, timezone);
  }

  if (options.origin || options.localOnly) {
    rehomeGitRemotes(root, {
      origin: options.origin,
      localOnly: Boolean(options.localOnly),
    });
  }

  const syncedRepos = shouldSyncReposVocab ? syncReposVocab(root, { scanSiblings: options.scanSiblings !== false }) : false;

  const scaffold = scaffoldMemberWorkspace(root, {
    member,
    role: options.role ? String(options.role).trim() : null,
    disclosure,
    explicitDisclosure,
    scanSiblings: options.scanSiblings !== false,
  });

  const teammateTokens = Array.isArray(options.teammates)
    ? options.teammates
    : String(options.teammates ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  const addedTeammates = [];
  for (const rawToken of teammateTokens) {
    const [rawId, ...roleParts] = String(rawToken).split(':');
    const tmId = String(rawId ?? '').trim().toLowerCase();
    const tmRole = roleParts.join(':').trim() || 'member';
    if (!tmId || !/^[a-z0-9][a-z0-9_-]*$/.test(tmId) || sysNames.has(tmId) || tmId === member) {
      continue;
    }
    updateMembersVocab(root, {
      member: tmId,
      role: tmRole,
      tone: 'balanced',
      pruneStarters: false,
    });
    scaffoldMemberWorkspace(root, {
      member: tmId,
      role: tmRole,
      scanSiblings: false,
    });
    addedTeammates.push({ member: tmId, role: tmRole });
  }

  const envUpdate = options.updateEnv === false
    ? { updated_keys: [] }
    : upsertEnvVariables(resolve(root, '.env'), {
        MEMBER: member,
        LANGUAGE: lang,
        HEY_TONE: tone,
        TZ: timezone,
      });

  const markerPath = resolve(root, '.hey', 'setup-initialized.json');
  mkdirSync(dirname(markerPath), { recursive: true });
  writeFileSync(
    markerPath,
    JSON.stringify(
      {
        initialized_at: new Date().toISOString(),
        member,
        mode,
        language: lang,
        tone,
        timezone,
        disclosure,
      },
      null,
      2,
    ) + '\n',
    'utf8',
  );

  if (mode === 'init') {
    const pkgVersions = readPackageToolingVersions(root);
    writeTeamSetupStamp(root, {
      initialized_at: new Date().toISOString(),
      initialized_by: member,
      template_url: UPSTREAM_TEMPLATE_URL,
      template_version: pkgVersions.version,
      skills_version: pkgVersions.skillsVersion,
    });
  }

  const stage1DoneAfterApply = mode === 'join' || !inspectGitRemotes(root).needs_rehome;
  updateWizardState(root, {
    completeStages: stage1DoneAfterApply ? [1, 2] : [2],
    wizardActive: true,
  });

  let gitIdentity = null;
  if (existsSync(resolve(root, '.git'))) {
    const existingNameProbe = runProbe('git', ['-C', root, 'config', 'user.name'], root);
    const existingEmailProbe = runProbe('git', ['-C', root, 'config', 'user.email'], root);
    const existingName = existingNameProbe.ok ? existingNameProbe.output : '';
    const existingEmail = existingEmailProbe.ok ? existingEmailProbe.output : '';
    const requestedName = options.gitName ? String(options.gitName).trim() : '';
    const requestedEmail = options.gitEmail ? String(options.gitEmail).trim() : '';
    let githubName = '';
    let githubEmail = '';
    if ((!requestedName && !existingName) || (!requestedEmail && !existingEmail)) {
      if (options.probeGithubIdentity !== false) {
        const ghAuth = runProbe('gh', ['auth', 'status', '-h', 'github.com'], root);
        if (ghAuth.ok) {
          const ghUserRes = runProbe('gh', ['api', '/user'], root);
          if (ghUserRes.ok && ghUserRes.output) {
            try {
              const user = JSON.parse(ghUserRes.output);
              githubName = String(user?.name || user?.login || '').trim();
              if (user?.email) {
                githubEmail = String(user.email).trim();
              } else if (user?.login) {
                githubEmail = user?.id
                  ? `${user.id}+${user.login}@users.noreply.github.com`
                  : `${user.login}@users.noreply.github.com`;
              }
            } catch { /* ignore malformed gh output */ }
          }
        }
      }
    }
    const effectiveName = requestedName || existingName || githubName || capitalize(member);
    const effectiveEmail = requestedEmail || existingEmail || githubEmail || `${member}@users.noreply.local`;
    let autoConfigured = false;
    if (requestedName || !existingName) {
      runProbe('git', ['-C', root, 'config', 'user.name', effectiveName], root);
      if (!existingName && !requestedName) autoConfigured = true;
    }
    if (requestedEmail || !existingEmail) {
      runProbe('git', ['-C', root, 'config', 'user.email', effectiveEmail], root);
      if (!existingEmail && !requestedEmail) autoConfigured = true;
    }
    gitIdentity = {
      user_name: effectiveName,
      user_email: effectiveEmail,
      auto_configured: autoConfigured,
    };
  }

  const appliedCapabilities = [];
  if (options.runUpgrade !== false) {
    if (existsSync(resolve(root, '.git'))) {
      runProbe('git', ['config', 'core.hooksPath', '.githooks'], root);
      appliedCapabilities.push('git-hooks');
    }
    buildIndexes(root);
    buildCatalogDatabase(root);
    appliedCapabilities.push('derived-index');

    if (existsSync(resolve(root, 'scripts', 'kg.mjs'))) {
      const kgRes = runProbe(process.execPath, ['scripts/kg.mjs', 'build'], root);
      if (kgRes.ok) appliedCapabilities.push('intelligence-graph');
    }
  }

  const validation = validateRepository(root);
  const errors = validation.report.issues.filter((i) => i.level === 'error').length;
  const warnings = validation.report.issues.filter((i) => i.level === 'warning').length;

  return {
    ok: errors === 0,
    mode,
    member,
    language: lang,
    tone,
    timezone,
    disclosure,
    pruned_starters: pruneStarters,
    pruned_encoded_orphans: prunedEncodedOrphans,
    synced_repos_vocab: syncedRepos,
    reassigned_starter_artifacts: reassigned,
    env_updated_keys: envUpdate.updated_keys,
    applied_capabilities: appliedCapabilities,
    ...scaffold,
    added_teammates: addedTeammates,
    git_identity: gitIdentity,
    git: inspectGitRemotes(root),
    teammate_join_prompt: buildTeammateJoinPrompts(root),
    bridge_prompt: buildCrossRepoBridgePrompts(root),
    validation: {
      errors,
      warnings,
      issues: validation.report.issues,
    },
  };
}

const GITHUB_DEFAULT_SCOPES = 'write:org,user:email';

function defaultGithubRunner(cmd, args, cwd, options = {}) {
  try {
    const stdout = execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      timeout: options.timeoutMs ?? 120000,
      input: options.input,
      stdio: [options.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(options.env ?? {}) },
    });
    const text = String(stdout ?? '');
    return {
      ok: true,
      status: 0,
      stdout: text,
      stderr: '',
      output: text.trim(),
    };
  } catch (error) {
    const stdout = String(error?.stdout ?? '');
    const stderr = String(error?.stderr ?? error?.message ?? '');
    return {
      ok: false,
      status: Number.isInteger(error?.status) ? error.status : 1,
      stdout,
      stderr,
      output: `${stderr}\n${stdout}`.trim(),
    };
  }
}

function tryParseJson(text, fallback = null) {
  const raw = String(text ?? '').trim();
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    const objIdx = raw.indexOf('{');
    const arrIdx = raw.indexOf('[');
    const startIdx = objIdx >= 0 && (arrIdx < 0 || objIdx < arrIdx) ? objIdx : arrIdx;
    if (startIdx > 0) {
      try {
        return JSON.parse(raw.slice(startIdx));
      } catch {
        return fallback;
      }
    }
    return fallback;
  }
}

export function parseGithubRepoTarget(input) {
  const raw = String(input ?? '').trim();
  if (!raw || raw.startsWith('/') || raw.startsWith('.') || raw.startsWith('file://')) {
    return null;
  }
  let match = raw.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  if (!match) {
    match = raw.match(/^(?:ssh:\/\/)?git@github\.com[:/]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  }
  if (!match) {
    match = raw.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/);
  }
  if (!match) return null;
  const owner = match[1];
  const repo = match[2].replace(/\.git$/i, '');
  if (!owner || !repo) return null;
  return {
    host: 'github.com',
    owner,
    repo,
    full_name: `${owner}/${repo}`,
    https_url: `https://github.com/${owner}/${repo}.git`,
  };
}

function deriveSuggestedGitIdentity(user, emails) {
  const login = String(user?.login ?? '').trim() || null;
  const displayName = String(user?.name ?? '').trim() || login;
  const emailList = Array.isArray(emails) ? emails : [];
  const primaryVerified = emailList.find((e) => e?.primary && e?.verified && e?.email);
  const anyVerified = emailList.find((e) => e?.verified && e?.email);
  const directEmail = user?.email ? String(user.email).trim() : null;
  const noreply = login
    ? (user?.id ? `${user.id}+${login}@users.noreply.github.com` : `${login}@users.noreply.github.com`)
    : null;
  const email = primaryVerified?.email || anyVerified?.email || directEmail || noreply || null;
  return {
    login,
    name: displayName,
    email,
  };
}

function inspectRepoAccessViaGh(runner, root, repoTarget, activeOrgNames) {
  if (!repoTarget) return null;
  const res = runner('gh', ['api', '-i', `/repos/${repoTarget.full_name}`], root);
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const ssoMatch = combined.match(/x-github-sso:\s*required;\s*url=([^\s;,\r\n]+)/i);
  const body = tryParseJson(res.stdout, null) ?? tryParseJson(combined, null);
  const message = String(body?.message || res.stderr || res.output || '').trim();

  if (res.ok && body && body.full_name) {
    return {
      full_name: repoTarget.full_name,
      accessible: true,
      private: Boolean(body.private),
      permissions: {
        pull: Boolean(body.permissions?.pull ?? true),
        push: Boolean(body.permissions?.push),
        admin: Boolean(body.permissions?.admin),
      },
      reason: 'ok',
      sso_authorize_url: null,
      admin_approval_url: null,
    };
  }

  if (ssoMatch?.[1] || /saml/i.test(message)) {
    return {
      full_name: repoTarget.full_name,
      accessible: false,
      reason: 'saml-sso-required',
      message: message || 'Organization SAML SSO authorization is required.',
      sso_authorize_url: ssoMatch?.[1] || `https://github.com/orgs/${repoTarget.owner}/sso`,
      admin_approval_url: null,
    };
  }

  if (/oauth app access restrictions/i.test(message) || activeOrgNames.has(repoTarget.owner.toLowerCase())) {
    return {
      full_name: repoTarget.full_name,
      accessible: false,
      reason: 'oauth-app-restricted-or-no-access',
      message: message || `Access to ${repoTarget.full_name} is blocked or unapproved for GitHub CLI.`,
      sso_authorize_url: null,
      admin_approval_url: `https://github.com/organizations/${repoTarget.owner}/settings/oauth_application_policy`,
    };
  }

  return {
    full_name: repoTarget.full_name,
    accessible: false,
    reason: 'not-found-or-uninvited',
    message: message || `Repository ${repoTarget.full_name} is not accessible yet.`,
    sso_authorize_url: null,
    admin_approval_url: null,
  };
}

export function inspectGithubOnboarding(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const runner = options.runner ?? defaultGithubRunner;
  const hasGitRepo = existsSync(resolve(root, '.git'));
  const remotes = hasGitRepo ? inspectGitRemotes(root) : null;

  let repoTarget = options.repo ? parseGithubRepoTarget(options.repo) : null;
  if (!repoTarget && remotes?.origin_url && !remotes.origin_is_upstream_template) {
    repoTarget = parseGithubRepoTarget(remotes.origin_url);
  }
  const targetOrg = String(options.org || repoTarget?.owner || '').trim() || null;

  const ghVer = runner('gh', ['--version'], root);
  const ghAuth = ghVer.ok ? runner('gh', ['auth', 'status', '-h', 'github.com'], root) : { ok: false, output: '' };
  const gcmVer = runner('git-credential-manager', ['--version'], root);
  const gitScopeArgs = hasGitRepo ? ['-C', root, 'config'] : ['config', '--global'];
  const gitNameRes = runner('git', [...gitScopeArgs, 'user.name'], root);
  const gitEmailRes = runner('git', [...gitScopeArgs, 'user.email'], root);

  const gitIdentity = {
    scope: hasGitRepo ? 'local' : 'global',
    user_name: gitNameRes.ok && gitNameRes.output ? gitNameRes.output : null,
    user_email: gitEmailRes.ok && gitEmailRes.output ? gitEmailRes.output : null,
    configured: Boolean(gitNameRes.ok && gitNameRes.output && gitEmailRes.ok && gitEmailRes.output),
  };

  let user = null;
  let suggestedIdentity = null;
  let pendingOrgInvites = [];
  let pendingRepoInvites = [];
  let repoAccess = null;
  const activeOrgNames = new Set();

  if (ghAuth.ok) {
    const userRes = runner('gh', ['api', '/user'], root);
    const parsedUser = userRes.ok ? tryParseJson(userRes.stdout, null) : null;
    if (parsedUser?.login) {
      user = {
        login: parsedUser.login,
        id: parsedUser.id ?? null,
        name: parsedUser.name ?? null,
        email: parsedUser.email ?? null,
      };
      const emailsRes = runner('gh', ['api', '/user/emails'], root);
      const parsedEmails = emailsRes.ok ? tryParseJson(emailsRes.stdout, []) : [];
      suggestedIdentity = deriveSuggestedGitIdentity(user, parsedEmails);
    }

    const pendingOrgsRes = runner('gh', ['api', '/user/memberships/orgs?state=pending'], root);
    const pendingOrgs = pendingOrgsRes.ok ? tryParseJson(pendingOrgsRes.stdout, []) : [];
    if (Array.isArray(pendingOrgs)) {
      pendingOrgInvites = pendingOrgs
        .map((entry) => ({
          org: entry?.organization?.login ?? null,
          role: entry?.role ?? 'member',
          state: entry?.state ?? 'pending',
          web_invite_url: entry?.organization?.login
            ? `https://github.com/orgs/${entry.organization.login}/invitation`
            : null,
        }))
        .filter((item) => item.org);
    }

    const activeOrgsRes = runner('gh', ['api', '/user/memberships/orgs?state=active'], root);
    const activeOrgs = activeOrgsRes.ok ? tryParseJson(activeOrgsRes.stdout, []) : [];
    if (Array.isArray(activeOrgs)) {
      for (const entry of activeOrgs) {
        const login = entry?.organization?.login;
        if (login) activeOrgNames.add(String(login).toLowerCase());
      }
    }

    const repoInvitesRes = runner('gh', ['api', '/user/repository_invitations'], root);
    const repoInvites = repoInvitesRes.ok ? tryParseJson(repoInvitesRes.stdout, []) : [];
    if (Array.isArray(repoInvites)) {
      pendingRepoInvites = repoInvites
        .map((inv) => ({
          id: inv?.id ?? null,
          full_name: inv?.repository?.full_name ?? null,
          owner: inv?.repository?.owner?.login ?? null,
          permissions: inv?.permissions ?? null,
          html_url: inv?.html_url ?? (inv?.repository?.full_name ? `https://github.com/${inv.repository.full_name}/invitations` : null),
        }))
        .filter((inv) => inv.id !== null && inv.full_name);
    }

    if (repoTarget) {
      repoAccess = inspectRepoAccessViaGh(runner, root, repoTarget, activeOrgNames);
    }
  }

  return {
    ok: true,
    repo_root: root,
    target_org: targetOrg,
    target_repo: repoTarget?.full_name ?? null,
    gh: {
      installed: ghVer.ok,
      authenticated: ghAuth.ok,
      version: ghVer.ok ? ghVer.output.split('\n')[0] : null,
    },
    gcm: {
      installed: gcmVer.ok,
      version: gcmVer.ok ? gcmVer.output.split('\n')[0] : null,
    },
    user,
    suggested_git_identity: suggestedIdentity,
    git_identity: gitIdentity,
    pending_org_invites: pendingOrgInvites,
    pending_repo_invites: pendingRepoInvites,
    repo_access: repoAccess,
    public_repo_warning: Boolean(
      repoAccess?.accessible &&
      repoAccess?.private === false &&
      repoTarget &&
      !isUpstreamTemplateRemote(repoTarget.https_url),
    ),
  };
}

export function completeGithubOnboarding(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const runner = options.runner ?? defaultGithubRunner;
  const scopes = String(options.scopes || GITHUB_DEFAULT_SCOPES).trim() || GITHUB_DEFAULT_SCOPES;
  const clipboard = options.clipboard !== false;
  const repoTarget = options.repo ? parseGithubRepoTarget(options.repo) : null;
  const filterOrg = String(options.org || repoTarget?.owner || '').trim().toLowerCase() || null;

  let status = inspectGithubOnboarding(root, { org: options.org, repo: options.repo, runner });
  if (!status.gh.installed) {
    throw new Error('GitHub CLI (gh) is not installed. Install gh first before running github-auth.');
  }

  let loginTriggered = false;
  let loginOutput = null;
  if (options.login && (!status.gh.authenticated || options.forceLogin)) {
    const loginArgs = ['auth', 'login', '--web'];
    if (clipboard) loginArgs.push('--clipboard');
    loginArgs.push('-h', 'github.com', '-p', 'https', '-s', scopes);
    const loginRes = runner('gh', loginArgs, root, { input: '\n', timeoutMs: 300000 });
    loginTriggered = true;
    loginOutput = loginRes.output || null;
    if (!loginRes.ok) {
      throw new Error(`GitHub browser login failed: ${loginRes.output || 'unknown error'}`);
    }
    status = inspectGithubOnboarding(root, { org: options.org, repo: options.repo, runner });
  }

  let gitCredentialConfigured = false;
  const gitIdentityUpdated = { user_name: false, user_email: false };
  if (status.gh.authenticated && options.syncGit !== false) {
    const setupGitRes = runner('gh', ['auth', 'setup-git', '-h', 'github.com'], root);
    gitCredentialConfigured = setupGitRes.ok;

    const hasGitRepo = existsSync(resolve(root, '.git'));
    const gitTargetArgs = hasGitRepo ? ['-C', root, 'config'] : ['config', '--global'];
    const suggested = status.suggested_git_identity;
    if (suggested?.name && (!status.git_identity.user_name || options.overwriteGitIdentity)) {
      const setName = runner('git', [...gitTargetArgs, 'user.name', suggested.name], root);
      gitIdentityUpdated.user_name = setName.ok;
    }
    if (suggested?.email && (!status.git_identity.user_email || options.overwriteGitIdentity)) {
      const setEmail = runner('git', [...gitTargetArgs, 'user.email', suggested.email], root);
      gitIdentityUpdated.user_email = setEmail.ok;
    }
  }

  const acceptedOrgInvites = [];
  const failedOrgInvites = [];
  const acceptedRepoInvites = [];
  const failedRepoInvites = [];

  if (status.gh.authenticated && options.acceptInvites !== false) {
    const matchingOrgs = status.pending_org_invites.filter(
      (inv) => !filterOrg || inv.org.toLowerCase() === filterOrg,
    );
    for (const inv of matchingOrgs) {
      const res = runner('gh', ['api', '-X', 'PATCH', `/user/memberships/orgs/${inv.org}`, '-f', 'state=active'], root);
      if (res.ok) {
        acceptedOrgInvites.push(inv.org);
      } else {
        failedOrgInvites.push({
          org: inv.org,
          error: res.output || 'failed to accept org invitation',
          fallback_url: inv.web_invite_url,
          refresh_hint: `gh auth refresh -h github.com -s ${scopes}`,
        });
      }
    }

    const matchingRepoInvites = status.pending_repo_invites.filter((inv) => {
      if (repoTarget) return inv.full_name.toLowerCase() === repoTarget.full_name.toLowerCase();
      if (filterOrg) return String(inv.owner || '').toLowerCase() === filterOrg;
      return true;
    });
    for (const inv of matchingRepoInvites) {
      const res = runner('gh', ['api', '-X', 'PATCH', `/user/repository_invitations/${inv.id}`], root);
      if (res.ok) {
        acceptedRepoInvites.push(inv.full_name);
      } else {
        failedRepoInvites.push({
          id: inv.id,
          full_name: inv.full_name,
          error: res.output || 'failed to accept repository invitation',
          fallback_url: inv.html_url,
        });
      }
    }
  }

  const finalStatus = inspectGithubOnboarding(root, { org: options.org, repo: options.repo, runner });
  const nextSteps = [];
  if (!finalStatus.gh.authenticated) {
    nextSteps.push({ kind: 'login-required', message: 'Run browser sign-in via `./hey setup github-auth --complete`.' });
  }
  if (finalStatus.repo_access && !finalStatus.repo_access.accessible) {
    if (finalStatus.repo_access.sso_authorize_url) {
      nextSteps.push({
        kind: 'saml-sso-required',
        url: finalStatus.repo_access.sso_authorize_url,
        message: 'Open the SSO link in your browser to authorize access for this organization.',
      });
    } else if (finalStatus.repo_access.admin_approval_url) {
      nextSteps.push({
        kind: 'oauth-app-approval-needed',
        url: finalStatus.repo_access.admin_approval_url,
        message: 'Ask an organization admin to approve GitHub CLI under Third-party Access → OAuth application policy.',
      });
    }
  }
  for (const failed of failedOrgInvites) {
    nextSteps.push({
      kind: 'manual-org-invite',
      url: failed.fallback_url,
      message: `Accept the pending invitation for ${failed.org} in the browser or refresh gh scopes.`,
    });
  }
  for (const failed of failedRepoInvites) {
    nextSteps.push({
      kind: 'manual-repo-invite',
      url: failed.fallback_url,
      message: `Accept the repository invitation for ${failed.full_name} in the browser.`,
    });
  }

  return {
    ok: finalStatus.gh.authenticated && (!finalStatus.repo_access || finalStatus.repo_access.accessible),
    login_triggered: loginTriggered,
    clipboard_device_code_enabled: clipboard,
    login_output: loginOutput,
    git_credential_configured: gitCredentialConfigured,
    git_identity_updated: gitIdentityUpdated,
    accepted_org_invites: acceptedOrgInvites,
    failed_org_invites: failedOrgInvites,
    accepted_repo_invites: acceptedRepoInvites,
    failed_repo_invites: failedRepoInvites,
    next_steps: nextSteps,
    status: finalStatus,
  };
}
