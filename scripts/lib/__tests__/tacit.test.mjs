import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  archiveTacit,
  buildWeeklyTacitSummary,
  captureTacit,
  evaluateTacit,
  formatWeeklyTacitText,
  listTacit,
  loadTacitEvents,
  mineLocalTranscripts,
  promoteTacit,
  validateSkillsRegistry,
} from '../tacit.mjs';

function makeFixtureRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-tacit-test-'));
  mkdirSync(join(root, 'content', 'vocab'), { recursive: true });
  mkdirSync(join(root, 'content', 'decisions'), { recursive: true });
  mkdirSync(join(root, 'workspace', 'member'), { recursive: true });
  mkdirSync(join(root, 'workspace', 'lead'), { recursive: true });
  mkdirSync(join(root, 'workspace', 'charlie'), { recursive: true });

  writeFileSync(
    join(root, 'content', 'vocab', 'members.yml'),
    [
      'members:',
      '  - name: member',
      '    role: engineer',
      '  - name: lead',
      '    role: lead',
      '  - name: charlie',
      '    role: engineer',
      '  - name: advisor',
      '    role: external-advisor',
      '  - name: system',
      '    role: agent-runtime',
      '  - name: team',
      '    role: shared',
    ].join('\n') + '\n',
    'utf8'
  );

  writeFileSync(
    join(root, 'content', 'vocab', 'areas.yml'),
    'areas:\n  - name: Team\n    status: active\n'
  );

  writeFileSync(
    join(root, 'workspace', 'charlie', 'profile.md'),
    '# Charlie\n\n## Prompt Privacy\n\n- Private by default; sharing is opt-in.\n',
    'utf8'
  );

  return root;
}

describe('tacit feedback loop ledger', () => {
  it('captures with hey.tacit.event.v1 schema, reads legacy mgmt.tacit.event.v1, deduplicates, and auto-elevates', () => {
    const root = makeFixtureRepo();
    try {
      const first = captureTacit(root, {
        member: 'member',
        kind: 'taste',
        layer: 'personal',
        pattern: 'Ban "is A, not B" contrast clichés in copy',
        evidence: 'Landing page session t05',
        source: 'agent-passive',
        ts: '2026-12-01T01:00:00Z',
      });
      assert.equal(first.deduped, false);
      assert.equal(first.event.schema, 'hey.tacit.event.v1');
      assert.equal(first.item.status, 'captured');
      assert.equal(first.item.occurrences, 1);

      // Legacy schema event in the same file is also accepted on read
      writeFileSync(
        first.path,
        readFileSync(first.path, 'utf8') +
          JSON.stringify({
            schema: 'mgmt.tacit.event.v1',
            event_id: 'ev_legacy_01',
            member: 'member',
            ts: '2026-12-01T01:05:00Z',
            id: 't_legacy_01',
            op: 'capture',
            kind: 'standard',
            layer: 'personal',
            severity: 'normal',
            pattern: 'Legacy schema pattern',
          }) +
          '\n',
        'utf8'
      );
      assert.equal(loadTacitEvents(root, 'member').length, 2);

      const dup = captureTacit(root, {
        member: 'member',
        kind: 'taste',
        pattern: 'ban "is A, not B" contrast clichés in copy',
        evidence: 'Duplicate same day',
        ts: '2026-12-01T10:00:00Z',
      });
      assert.equal(dup.deduped, true);
      assert.equal(dup.item.occurrences, 1);

      const second = captureTacit(root, {
        member: 'member',
        kind: 'taste',
        pattern: 'Ban "is A, not B" contrast clichés in copy',
        evidence: 'Docs rewrite session',
        source: 'agent-passive',
        ts: '2026-12-03T01:00:00Z',
      });
      assert.equal(second.deduped, false);
      assert.equal(second.reinforced, true);
      assert.equal(second.item.occurrences, 2);
      assert.equal(second.item.status, 'candidate');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('immediately marks high-severity signals as candidates and enforces #prompt-privacy', () => {
    const root = makeFixtureRepo();
    try {
      const high = captureTacit(root, {
        member: 'member',
        kind: 'instruction',
        severity: 'high',
        pattern: 'Never leak internal approval files to public docs',
        evidence: 'docs session t34',
        ts: '2026-12-02T01:00:00Z',
      });
      assert.equal(high.item.status, 'candidate');

      assert.throws(
        () =>
          captureTacit(root, {
            member: 'charlie',
            kind: 'taste',
            pattern: 'Prefer compact YAML tables',
            evidence: 'unconsented',
          }),
        /Prompt Privacy/
      );

      const consented = captureTacit(root, {
        member: 'charlie',
        kind: 'taste',
        pattern: 'Prefer compact YAML tables',
        evidence: 'explicitly consented',
        consent: true,
        ts: '2026-12-02T02:00:00Z',
      });
      assert.equal(consented.item.consent, true);
      assert.equal(consented.item.member, 'charlie');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('promotes with area, tracks post-promotion drift, evaluates verdicts, and summarizes weekly', () => {
    const root = makeFixtureRepo();
    try {
      const cap = captureTacit(root, {
        member: 'member',
        kind: 'standard',
        severity: 'high',
        pattern: 'Pin right-most APY column across sibling tables',
        evidence: 'portfolio design t42',
        ts: '2026-12-01T00:00:00Z',
      });

      const prom = promoteTacit(root, {
        id: cap.item.id,
        member: 'member',
        layer: 'know-how',
        targetRef: '.claude/skills/ui-craft/SKILL.md',
        note: 'Shared table craft skill',
        ts: '2026-12-01T02:00:00Z',
      });
      assert.equal(prom.item.status, 'promoted');
      assert.equal(prom.item.target_ref, '.claude/skills/ui-craft/SKILL.md');

      // Re-violation after promotion increments drift_count
      const drifted = captureTacit(root, {
        member: 'member',
        pattern: 'Pin right-most APY column across sibling tables',
        evidence: 'Still used justify-between in Borrow table',
        drift: true,
        ts: '2026-12-01T03:00:00Z',
      });
      assert.equal(drifted.item.drift_count, 1);

      const ev = evaluateTacit(root, {
        id: cap.item.id,
        member: 'member',
        evaluator: 'lead',
        verdict: 'adopt',
        note: 'Matches product clarity goals',
        ts: '2026-12-02T01:00:00Z',
      });
      assert.equal(ev.item.status, 'adopted');
      assert.equal(ev.item.evaluations.length, 1);

      // Team-standard promotion with scaffoldDecision uses area: Team
      const cap2 = captureTacit(root, {
        member: 'member',
        kind: 'instruction',
        severity: 'high',
        pattern: 'Run doc-sync-gate after schema or infra changes',
        evidence: '38 sessions',
        ts: '2026-12-02T01:00:00Z',
      });
      const prom2 = promoteTacit(root, {
        id: cap2.item.id,
        member: 'member',
        layer: 'team-standard',
        scaffoldDecision: true,
        ts: '2026-12-02T02:00:00Z',
      });
      assert.ok(prom2.decision_artifact);
      assert.ok(existsSync(prom2.decision_artifact.path));
      const decisionBody = readFileSync(prom2.decision_artifact.path, 'utf8');
      assert.match(decisionBody, /decision_status: proposed/);
      assert.match(decisionBody, /area: Team/);

      const weekly = buildWeeklyTacitSummary(root, { today: '2026-12-02' });
      assert.equal(weekly.counts.adopted, 1);
      assert.equal(weekly.counts.awaiting_evaluation, 1);
      assert.equal(weekly.counts.drift_alerts, 1);
      assert.match(formatWeeklyTacitText(weekly), /Drift alerts/);

      const arch = archiveTacit(root, { id: cap2.item.id, member: 'member', note: 'Merged into ADR' });
      assert.equal(arch.item.status, 'archived');
      assert.equal(listTacit(root, { member: 'member' }).length, 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('mines Antigravity and Claude transcripts, pre-screens suspected drifts, and validates skills registry', () => {
    const root = makeFixtureRepo();
    const agyRoot = mkdtempSync(join(tmpdir(), 'hey-agy-mine-'));
    const claudeRoot = mkdtempSync(join(tmpdir(), 'hey-claude-mine-'));
    try {
      // Seed a promoted item with deterministic-guard and watch_terms
      const cap = captureTacit(root, {
        member: 'member',
        kind: 'standard',
        severity: 'high',
        pattern: 'Keep skill description under 25 words',
        evidence: 'weekly-report build cap',
        ts: '2026-11-28T00:00:00Z',
      });
      const prom = promoteTacit(root, {
        id: cap.item.id,
        member: 'member',
        layer: 'team-standard',
        graduation: 'deterministic-guard',
        targetRef: 'scripts/lib/tacit.mjs#validateSkillsRegistry',
        watchTerms: ['25 words', 'weekly-report'],
        ts: '2026-11-29T00:00:00Z',
      });
      assert.equal(prom.item.graduation, 'deterministic-guard');
      assert.deepEqual(prom.item.watch_terms, ['25 words', 'weekly-report']);

      // Fixture Antigravity transcript
      const agyLogDir = join(agyRoot, 'brain', 'sess-1111', '.system_generated', 'logs');
      mkdirSync(agyLogDir, { recursive: true });
      writeFileSync(
        join(agyLogDir, 'transcript.jsonl'),
        [
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-01T05:00:00Z',
            content: '<USER_REQUEST>\njust check status\n</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-01T05:10:00Z',
            content: '<USER_REQUEST>\n[plan review] internal\n</USER_REQUEST>',
          }),
          JSON.stringify({
            type: 'USER_INPUT',
            source: 'USER_EXPLICIT',
            created_at: '2026-12-01T05:20:00Z',
            content: '<USER_REQUEST>\nweekly-report build failed because 25 words cap was exceeded\n</USER_REQUEST>',
          }),
        ].join('\n') + '\n',
        'utf8'
      );

      // Fixture Claude transcript
      const claudeProjDir = join(claudeRoot, 'proj-a');
      mkdirSync(claudeProjDir, { recursive: true });
      writeFileSync(
        join(claudeProjDir, 'claude-sess-1.jsonl'),
        [
          JSON.stringify({
            type: 'user',
            timestamp: '2026-12-01T06:00:00Z',
            message: { content: '항상 문서화도 같이 확인해' },
          }),
        ].join('\n') + '\n',
        'utf8'
      );

      const mined = mineLocalTranscripts(root, {
        member: 'member',
        since: '2026-11-30',
        antigravityRoot: agyRoot,
        claudeRoot,
      });
      assert.equal(mined.scanned_files, 2);
      assert.equal(mined.total_candidate_turns, 2);
      assert.equal(mined.suspected_drifts.length, 1);
      assert.equal(mined.suspected_drifts[0].tacit_id, cap.item.id);
      assert.ok(mined.suspected_drifts[0].matched_terms.includes('25 words'));

      // #prompt-privacy enforced on mineLocalTranscripts
      assert.throws(
        () => mineLocalTranscripts(root, { member: 'charlie', antigravityRoot: agyRoot, claudeRoot }),
        /Prompt Privacy/
      );

      // validateSkillsRegistry: 1 compliant dual-mirrored skill in skills/, 1 over-cap skill without mirrors
      mkdirSync(join(root, 'skills', 'good-skill'), { recursive: true });
      mkdirSync(join(root, '.agents', 'skills'), { recursive: true });
      mkdirSync(join(root, '.claude'), { recursive: true });
      writeFileSync(
        join(root, 'skills', 'good-skill', 'SKILL.md'),
        '---\nname: good-skill\ndescription: Short valid description.\nowner: member\napplies_to: [hey-mgmt, tests]\n---\n',
        'utf8'
      );
      symlinkSync('../../skills/good-skill', join(root, '.agents', 'skills', 'good-skill'));
      symlinkSync('../skills', join(root, '.claude', 'skills'));
      mkdirSync(join(root, 'skills', 'bad-skill'), { recursive: true });
      writeFileSync(
        join(root, 'skills', 'bad-skill', 'SKILL.md'),
        `---\nname: wrong-name\ndescription: ${Array(27).fill('word').join(' ')}\nowner: member\napplies_to: [a, b, c, d, e, f, g, h, i, j, k, l, m]\n---\n`,
        'utf8'
      );

      mkdirSync(join(root, 'skills', 'unowned-skill'), { recursive: true });
      writeFileSync(
        join(root, 'skills', 'unowned-skill', 'SKILL.md'),
        '---\nname: unowned-skill\ndescription: Missing owner.\n---\n',
        'utf8'
      );
      mkdirSync(join(root, 'skills', 'broken-yaml-skill'), { recursive: true });
      writeFileSync(
        join(root, 'skills', 'broken-yaml-skill', 'SKILL.md'),
        '---\nname: broken-yaml-skill\ndescription: Unquoted colon: breaks yaml\n---\n',
        'utf8'
      );

      const reg = validateSkillsRegistry(root);
      assert.equal(reg.checked, 2);
      assert.equal(reg.warnings.length, 6);
      assert.ok(reg.warnings.some((w) => w.includes('unowned-skill') && w.includes('missing owner')));
      assert.ok(reg.warnings.some((w) => w.includes('broken-yaml-skill') && w.includes('invalid YAML')));

      // Verify hey-mgmt's own canonical skills/ + .claude/skills -> ../skills + .agents/skills/* pass with 0 warnings
      const repoReg = validateSkillsRegistry(process.cwd());
      assert.equal(repoReg.checked, 17);
      assert.deepEqual(repoReg.warnings, []);
    } finally {
      rmSync(root, { recursive: true, force: true });
      rmSync(agyRoot, { recursive: true, force: true });
      rmSync(claudeRoot, { recursive: true, force: true });
    }
  });
});
