import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';

const ZERO_OID = '0'.repeat(40);
const ALLOW_MARKER_RE = /(?:hey-secret:allow|gitleaks:allow)/i;
const DATA_URI_RE = /data:[a-z0-9/+.-]+;base64,[A-Za-z0-9+/=]{16,}/gi;

const FORBIDDEN_PATH_PATTERNS = [
  {
    id: 'ENV_FILE',
    test: (p) => {
      const base = p.split('/').pop() || '';
      if (base === '.env.example') return false;
      return base === '.env' || base.startsWith('.env.');
    },
    message: 'Dotenv secret file must not be tracked in Git (keep only .env.example).',
  },
  {
    id: 'KEY_OR_CERT_FILE',
    test: (p) => /\.(?:pem|key|p12|pfx|keystore|kdbx|seed|mnemonic)$/i.test(p),
    message: 'Private key, certificate, keystore, or seed phrase file must not be tracked in Git.',
  },
  {
    id: 'SSH_PRIVATE_KEY_FILE',
    test: (p) => {
      if (/\.pub$/i.test(p)) return false;
      return /(?:^|\/)id_(?:rsa|ed25519|ecdsa|dsa)(?:\.[^.]+)?$/i.test(p);
    },
    message: 'SSH private key file must not be tracked in Git (only *.pub is allowed).',
  },
  {
    id: 'CLOUD_CREDENTIAL_JSON',
    test: (p) => /(?:^|\/)[^/]*(?:service-account|client_secret|google-sa)[^/]*\.json$/i.test(p),
    message: 'Cloud service-account or OAuth client secret JSON must not be tracked in Git.',
  },
  {
    id: 'NPMRC_FILE',
    test: (p) => /(?:^|\/)\.npmrc$/i.test(p),
    message: '.npmrc may contain registry auth tokens and must not be tracked in Git.',
  },
  {
    id: 'LOCAL_PRIVATE_ENCLAVE',
    test: (p) => /^workspace\/[^/]+\/local(?:\/|$)/i.test(p),
    message: 'Local undisclosed enclave workspace/<member>/local/ must never be tracked in Git.',
  },
];

const BUILTIN_SECRET_RULES = [
  {
    id: 'PRIVATE_KEY_BLOCK',
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----[\s\S]{0,64}?([A-Za-z0-9+/=\s]{36,})-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY-----/g,
    multiline: true,
    validate: (match) => {
      const body = String(match[1] ?? '').replace(/\s+/g, '');
      return body.length >= 36 && !/\.\.\.|example|placeholder|dummy/i.test(match[0]);
    },
    message: 'PEM/SSH private key block detected.',
  },
  {
    id: 'GOOGLE_SERVICE_ACCOUNT_KEY',
    regex: /"type"\s*:\s*"service_account"[\s\S]{0,600}?"private_key"\s*:\s*"(-----BEGIN [A-Z ]*PRIVATE KEY-----[^"]{36,})"/g,
    multiline: true,
    validate: (match) => !/\.\.\.|example|placeholder/i.test(match[1]),
    message: 'Google service account private key JSON detected.',
  },
  {
    id: 'GITHUB_TOKEN',
    regex: /(?<![A-Za-z0-9_])((?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})(?![A-Za-z0-9_])/g,
    message: 'GitHub personal access or OAuth token detected.',
  },
  {
    id: 'SLACK_TOKEN',
    regex: /(?<![A-Za-z0-9_-])(xox[baprs]-[0-9]{8,}-[0-9A-Za-z-]{16,})(?![A-Za-z0-9_-])/g,
    message: 'Slack API token detected.',
  },
  {
    id: 'SLACK_WEBHOOK',
    regex: /(https:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,})/g,
    message: 'Slack incoming webhook URL detected.',
  },
  {
    id: 'AI_API_KEY',
    regex: /(?<![A-Za-z0-9_-])(sk-ant-api[0-9]{2}-[A-Za-z0-9_-]{32,}|sk-(?:proj|svcacct)-[A-Za-z0-9_-]{32,}|sk-[A-Za-z0-9]{40,})(?![A-Za-z0-9_-])/g,
    message: 'AI provider API key detected.',
  },
  {
    id: 'AWS_ACCESS_KEY_ID',
    regex: /(?<![A-Za-z0-9+/=_-])((?:AKIA|ASIA)[0-9A-Z]{16})(?![A-Za-z0-9+/=_-])/g,
    message: 'AWS access key ID detected.',
  },
  {
    id: 'AWS_SECRET_ACCESS_KEY',
    regex: /(?:aws_secret_access_key|aws_secret_key)\s*[:=]\s*['"`]?([A-Za-z0-9/+=]{40})['"`]?(?![A-Za-z0-9/+=])/gi,
    redactGroup: 1,
    message: 'AWS secret access key detected.',
  },
  {
    id: 'GOOGLE_API_OR_OAUTH_SECRET',
    regex: /(?<![A-Za-z0-9_-])(AIza[0-9A-Za-z_-]{35}|GOCSPX-[A-Za-z0-9_-]{24,})(?![A-Za-z0-9_-])/g,
    message: 'Google API key or OAuth client secret detected.',
  },
  {
    id: 'NOTION_TOKEN',
    regex: /(?<![A-Za-z0-9_-])(ntn_[A-Za-z0-9]{35,}|secret_[A-Za-z0-9]{40,})(?![A-Za-z0-9_-])/g,
    message: 'Notion integration token detected.',
  },
  {
    id: 'STRIPE_LIVE_KEY',
    regex: /(?<![A-Za-z0-9_])((?:sk|rk)_live_[0-9a-zA-Z]{24,})(?![A-Za-z0-9_])/g,
    message: 'Stripe live API key detected.',
  },
  {
    id: 'NPM_TOKEN',
    regex: /(?:(?<![A-Za-z0-9_])(npm_[A-Za-z0-9]{36})(?![A-Za-z0-9_])|_authToken\s*=\s*(?!\$\{)([^\s#'"`]{16,}))/g,
    redactGroup: 1,
    message: 'npm registry authentication token detected.',
  },
  {
    id: 'EVM_PRIVATE_KEY',
    regex: /(?:private[_ -]?key|priv[_ -]?key|deployer[_ -]?key|signer[_ -]?key|wallet[_ -]?key)\s*[:=]\s*['"`]?((?:0x)?[a-fA-F0-9]{64})['"`]?(?![a-fA-F0-9])/gi,
    redactGroup: 1,
    message: '64-hex EVM/crypto private key assignment detected.',
  },
  {
    id: 'SEED_MNEMONIC_PHRASE',
    regex: /(?:mnemonic|seed[_ -]?phrase|recovery[_ -]?phrase)\s*[:=]\s*['"`]([a-z]{3,8}(?:\s+[a-z]{3,8}){11,23})['"`]/gi,
    redactGroup: 1,
    message: 'Wallet seed/recovery mnemonic phrase detected.',
  },
  {
    id: 'URL_EMBEDDED_CREDENTIALS',
    regex: /https?:\/\/[^/\s:@'"]+:([^/\s@'"]{8,})@(?:github\.com|gitlab\.com|bitbucket\.org)/gi,
    redactGroup: 1,
    message: 'Credentials embedded in Git remote URL detected.',
  },
];

export function normalizeRelPath(relPath) {
  return String(relPath ?? '')
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/^\/+/, '');
}

export function isTestOrExamplePath(relPath) {
  const p = normalizeRelPath(relPath);
  if (!p) return false;
  if (p === '.env.example' || p.endsWith('/.env.example')) return true;
  if (/(?:^|\/)__tests__\//.test(p)) return true;
  return /\.(?:test|spec)\.[a-z0-9]+$/i.test(p);
}

export function maskSecretValue(value) {
  const raw = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (raw.length <= 10) return '[REDACTED]';
  return `${raw.slice(0, 4)}...${raw.slice(-4)}`;
}

function maskDataUris(text) {
  return String(text ?? '').replace(DATA_URI_RE, (m) => `[DATA_URI_${'*'.repeat(Math.max(4, Math.min(16, m.length - 12)))}]`);
}

function loadGovernancePolicy(repoRoot, explicitPolicy = null) {
  if (explicitPolicy && typeof explicitPolicy === 'object') return explicitPolicy;
  if (!repoRoot) return {};
  const govPath = resolve(repoRoot, 'content', 'policies', 'governance.yml');
  if (!existsSync(govPath)) return {};
  try {
    return parseYaml(readFileSync(govPath, 'utf8')) ?? {};
  } catch {
    return {};
  }
}

function compileCustomRules(policy) {
  const raw = policy?.secret_guard?.patterns;
  if (!Array.isArray(raw)) return [];
  const rules = [];
  for (let i = 0; i < raw.length; i += 1) {
    const entry = raw[i];
    const pattern = typeof entry === 'string' ? entry : entry?.regex;
    if (!pattern) continue;
    try {
      const flags = typeof entry === 'object' && entry?.flags ? String(entry.flags) : 'g';
      const normalizedFlags = flags.includes('g') ? flags : `${flags}g`;
      rules.push({
        id: (typeof entry === 'object' && entry?.id) ? String(entry.id) : `CUSTOM_SECRET_${i + 1}`,
        regex: new RegExp(pattern, normalizedFlags),
        message: (typeof entry === 'object' && entry?.message) ? String(entry.message) : 'Custom governance secret pattern detected.',
      });
    } catch {
      // Ignore invalid custom regex so validation does not crash.
    }
  }
  return rules;
}

export function checkForbiddenSecretPath(relPath, options = {}) {
  const p = normalizeRelPath(relPath);
  if (!p) return null;
  if (!options.includeTests && isTestOrExamplePath(p)) return null;
  for (const rule of FORBIDDEN_PATH_PATTERNS) {
    if (rule.test(p)) {
      return {
        rule_id: rule.id,
        severity: 'error',
        path: p,
        line: null,
        masked_preview: p.split('/').pop(),
        message: rule.message,
      };
    }
  }
  return null;
}

export function scanTextForSecrets(text, options = {}) {
  const relPath = options.relPath ? normalizeRelPath(options.relPath) : '';
  if (relPath && !options.includeTests && isTestOrExamplePath(relPath)) {
    return [];
  }

  const rawText = String(text ?? '');
  if (!rawText) return [];

  const masked = maskDataUris(rawText);
  const lines = masked.split(/\r?\n/);
  const rules = [...BUILTIN_SECRET_RULES, ...compileCustomRules(options.policy)];
  const findings = [];
  const seen = new Set();

  // 1. Multi-line rules (PEM private keys, service-account JSON)
  for (const rule of rules.filter((r) => r.multiline)) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(masked)) !== null) {
      if (rule.validate && !rule.validate(match)) continue;
      const startLine = masked.slice(0, match.index).split(/\r?\n/).length;
      const lineText = lines[startLine - 1] ?? '';
      if (ALLOW_MARKER_RE.test(lineText)) continue;
      const key = `${rule.id}:${startLine}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        rule_id: rule.id,
        severity: 'error',
        path: relPath || null,
        line: startLine,
        masked_preview: maskSecretValue(match[1] ?? match[0]),
        message: rule.message,
      });
    }
  }

  // 2. Single-line rules
  const singleRules = rules.filter((r) => !r.multiline);
  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineText = lines[idx];
    if (!lineText || ALLOW_MARKER_RE.test(lineText)) continue;
    for (const rule of singleRules) {
      rule.regex.lastIndex = 0;
      let match;
      while ((match = rule.regex.exec(lineText)) !== null) {
        if (rule.validate && !rule.validate(match)) continue;
        const secretGroup = (rule.redactGroup && match[rule.redactGroup]) ? match[rule.redactGroup] : (match[1] ?? match[0]);
        const lineNum = idx + 1;
        const key = `${rule.id}:${lineNum}:${match.index}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          rule_id: rule.id,
          severity: 'error',
          path: relPath || null,
          line: lineNum,
          masked_preview: maskSecretValue(secretGroup),
          message: rule.message,
        });
      }
    }
  }

  return findings;
}

export function redactSecretsInText(text, options = {}) {
  const raw = String(text ?? '');
  if (!raw) return { text: raw, redacted: false, rules: [] };

  const rules = [...BUILTIN_SECRET_RULES, ...compileCustomRules(options.policy)];
  let current = raw;
  const triggered = new Set();

  for (const rule of rules) {
    const re = new RegExp(rule.regex.source, rule.regex.flags);
    current = current.replace(re, (...args) => {
      const fullMatch = args[0];
      const matchObj = args.slice(0, -2);
      if (rule.validate && !rule.validate(matchObj)) return fullMatch;

      // Skip inline allowlisted lines for single-line matches
      if (!rule.multiline) {
        const offset = args.at(-2);
        const lineStart = current.lastIndexOf('\n', offset) + 1;
        const lineEnd = current.indexOf('\n', offset);
        const lineSlice = current.slice(lineStart, lineEnd === -1 ? current.length : lineEnd);
        if (ALLOW_MARKER_RE.test(lineSlice)) return fullMatch;
      }

      triggered.add(rule.id);
      const token = `[REDACTED:${rule.id}]`;
      if (rule.redactGroup && matchObj[rule.redactGroup]) {
        const secretVal = matchObj[rule.redactGroup];
        return fullMatch.replace(secretVal, token);
      }
      return token;
    });
  }

  return {
    text: current,
    redacted: triggered.size > 0,
    rules: [...triggered],
  };
}

function runGitText(repoRoot, args) {
  try {
    return execFileSync('git', ['-C', repoRoot, ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
    });
  } catch {
    return '';
  }
}

function scanUnifiedDiff(diffText, options = {}) {
  const findings = [];
  let currentFile = null;
  let newLineNum = 0;
  let pendingAdds = [];

  const flushPending = () => {
    if (!currentFile || pendingAdds.length === 0) {
      pendingAdds = [];
      return;
    }
    const blockText = pendingAdds.map((entry) => entry.text).join('\n');
    const hits = scanTextForSecrets(blockText, {
      relPath: currentFile,
      includeTests: options.includeTests,
      policy: options.policy,
    });
    for (const hit of hits) {
      const mappedLine = pendingAdds[hit.line - 1]?.line ?? hit.line;
      findings.push({
        ...hit,
        path: currentFile,
        line: mappedLine,
      });
    }
    pendingAdds = [];
  };

  for (const line of String(diffText ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) {
      flushPending();
      const m = line.match(/^diff --git a\/.+ b\/(.+)$/);
      currentFile = m ? normalizeRelPath(m[1]) : null;
      newLineNum = 0;
      continue;
    }
    if (line.startsWith('+++ b/')) {
      currentFile = normalizeRelPath(line.slice(6));
      continue;
    }
    if (line === '+++ /dev/null') {
      currentFile = null;
      continue;
    }
    if (line.startsWith('@@ ')) {
      flushPending();
      const hunk = line.match(/\+(\d+)(?:,\d+)?/);
      newLineNum = hunk ? Number(hunk[1]) : 1;
      continue;
    }
    if (currentFile && line.startsWith('+') && !line.startsWith('+++')) {
      pendingAdds.push({ line: newLineNum, text: line.slice(1) });
      newLineNum += 1;
      continue;
    }
    if (currentFile && !line.startsWith('-') && !line.startsWith('\\')) {
      flushPending();
      newLineNum += 1;
    }
  }
  flushPending();
  return findings;
}

export function scanStagedSecrets(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!existsSync(resolve(root, '.git'))) {
    return { ok: true, findings: [] };
  }

  const policy = loadGovernancePolicy(root, options.policy);
  const findings = [];

  const stagedPaths = runGitText(root, ['diff', '--cached', '--name-only', '--diff-filter=ACMR'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  for (const relPath of stagedPaths) {
    const pathHit = checkForbiddenSecretPath(relPath, { includeTests: options.includeTests });
    if (pathHit) findings.push(pathHit);
  }

  const diffText = runGitText(root, ['diff', '--cached', '-U0', '--no-color', '--diff-filter=ACMR']);
  findings.push(...scanUnifiedDiff(diffText, { includeTests: options.includeTests, policy }));

  return {
    ok: findings.length === 0,
    findings,
  };
}

export function parseGithubOwnerRepo(remoteUrl) {
  const raw = String(remoteUrl ?? '').trim();
  if (!raw || raw.startsWith('/') || raw.startsWith('.') || raw.startsWith('file://')) return null;
  let match = raw.match(/^https?:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  if (!match) {
    // Supports SSH aliases like git@github.com-team:owner/repo.git
    match = raw.match(/^(?:ssh:\/\/)?[^@\s]+@github\.com[^:/\s]*[:/]([^/\s]+)\/([^/\s#?]+?)(?:\.git)?\/?$/i);
  }
  if (!match) return null;
  return {
    owner: match[1],
    repo: match[2].replace(/\.git$/i, ''),
    full_name: `${match[1]}/${match[2].replace(/\.git$/i, '')}`,
  };
}

export async function verifyRemoteRepoPrivacy(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const env = options.env ?? process.env;
  const policy = loadGovernancePolicy(root, options.policy);
  const remoteUrl = String(options.remoteUrl ?? '').trim() || runGitText(root, ['remote', 'get-url', options.remoteName || 'origin']).trim();

  if (env.HEY_ALLOW_PUBLIC_REMOTE === '1' || policy?.secret_guard?.allow_public_remote === true) {
    return { ok: true, skipped: true, reason: 'explicitly-allowed' };
  }

  const parsed = parseGithubOwnerRepo(remoteUrl);
  if (!parsed) {
    return { ok: true, skipped: true, reason: 'non-github-or-local-remote' };
  }

  if (parsed.full_name.toLowerCase() === 'jyterencekim/hey-mgmt') {
    return { ok: true, skipped: true, reason: 'canonical-public-template' };
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    return { ok: true, skipped: true, reason: 'fetch-unavailable' };
  }

  try {
    const res = await fetchImpl(`https://api.github.com/repos/${parsed.full_name}`, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'hey-mgmt-secret-guard',
      },
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(2500) : undefined,
    });
    if (res.status === 200) {
      const body = await res.json();
      if (body && body.private === false) {
        return {
          ok: false,
          visibility: 'public',
          full_name: parsed.full_name,
          message: `Refusing push: remote GitHub repository "${parsed.full_name}" is PUBLIC. Make the repository private on GitHub, or set HEY_ALLOW_PUBLIC_REMOTE=1 if public visibility is intentional.`,
        };
      }
      return { ok: true, visibility: 'private', full_name: parsed.full_name };
    }
    return { ok: true, visibility: 'private-or-unauthenticated', full_name: parsed.full_name };
  } catch {
    // Fail-open when offline or API unreachable so local/airgapped workflows are never blocked.
    return { ok: true, skipped: true, reason: 'network-unavailable', full_name: parsed.full_name };
  }
}

export async function scanPrePushSecrets(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  if (!existsSync(resolve(root, '.git'))) {
    return { ok: true, findings: [], privacy: { ok: true, skipped: true } };
  }

  const policy = loadGovernancePolicy(root, options.policy);
  const remoteName = options.remoteName || 'origin';
  const findings = [];
  const lines = String(options.stdinText ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const commitRanges = [];
  for (const line of lines) {
    const [_localRef, localOid, _remoteRef, remoteOid] = line.split(/\s+/);
    if (!localOid || localOid === ZERO_OID) continue;
    if (!remoteOid || remoteOid === ZERO_OID) {
      const newCommits = runGitText(root, ['rev-list', localOid, '--not', `--remotes=${remoteName}`])
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      for (const sha of newCommits) commitRanges.push(`${sha}^!`);
    } else {
      commitRanges.push(`${remoteOid}..${localOid}`);
    }
  }

  for (const range of commitRanges) {
    const touchedFiles = runGitText(root, ['log', '--format=', '--name-only', '--diff-filter=ACMR', range])
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    for (const relPath of touchedFiles) {
      const pathHit = checkForbiddenSecretPath(relPath, { includeTests: options.includeTests });
      if (pathHit) findings.push(pathHit);
    }

    const patch = runGitText(root, ['log', '-p', '-U0', '--no-color', '--diff-filter=ACMR', range]);
    findings.push(...scanUnifiedDiff(patch, { includeTests: options.includeTests, policy }));
  }

  const privacy = await verifyRemoteRepoPrivacy(root, {
    remoteName,
    remoteUrl: options.remoteUrl,
    policy,
    fetchImpl: options.fetchImpl,
    env: options.env,
  });

  return {
    ok: findings.length === 0 && privacy.ok,
    findings,
    privacy,
  };
}

export function scanRepoSecrets(repoRoot, options = {}) {
  const root = resolve(repoRoot ?? process.cwd());
  const policy = loadGovernancePolicy(root, options.policy);
  if (options.staged) {
    return scanStagedSecrets(root, { includeTests: options.includeTests, policy });
  }
  if (options.range) {
    const patch = runGitText(root, ['log', '-p', '-U0', '--no-color', '--diff-filter=ACMR', options.range]);
    const touchedFiles = runGitText(root, ['log', '--format=', '--name-only', '--diff-filter=ACMR', options.range])
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    const findings = [];
    for (const relPath of touchedFiles) {
      const pathHit = checkForbiddenSecretPath(relPath, { includeTests: options.includeTests });
      if (pathHit) findings.push(pathHit);
    }
    findings.push(...scanUnifiedDiff(patch, { includeTests: options.includeTests, policy }));
    return { ok: findings.length === 0, findings };
  }

  const trackedFiles = runGitText(root, ['ls-files'])
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  const findings = [];
  for (const relPath of trackedFiles) {
    const pathHit = checkForbiddenSecretPath(relPath, { includeTests: options.includeTests });
    if (pathHit) findings.push(pathHit);
    const absPath = resolve(root, relPath);
    if (!existsSync(absPath)) continue;
    let content = '';
    try {
      content = readFileSync(absPath, 'utf8');
    } catch {
      continue;
    }
    if (content.includes('\u0000')) continue;
    findings.push(...scanTextForSecrets(content, { relPath, includeTests: options.includeTests, policy }));
  }
  return {
    ok: findings.length === 0,
    findings,
  };
}
