import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import {
  resolveMemberAlias,
  resolveSystemMember,
  validateMembersAliasesConfig,
} from '../members.mjs';
import { flagKnowledgeGap } from '../inbox.mjs';
import { buildLoopBrief, formatLoopBrief } from '../loop-control.mjs';
import { applySetup } from '../desk-setup.mjs';

function makeTmpRepo() {
  const root = mkdtempSync(join(tmpdir(), 'hey-alias-test-'));
  mkdirSync(resolve(root, 'content/vocab'), { recursive: true });
  mkdirSync(resolve(root, 'content/tasks'), { recursive: true });
  mkdirSync(resolve(root, 'workspace/system/inbox/open'), { recursive: true });
  mkdirSync(resolve(root, 'workspace/jimin/inbox/open'), { recursive: true });
  mkdirSync(resolve(root, 'workspace/minjun/inbox/open'), { recursive: true });
  writeFileSync(
    resolve(root, 'content/vocab/members.yml'),
    [
      'aliases:',
      '  system: system',
      '  curator: system',
      '  lead: jimin',
      '  operator: jimin',
      'members:',
      '  - name: jimin',
      '    role: team-lead',
      '  - name: minjun',
      '    role: engineer',
      '  - name: team',
      '    role: shared',
      '    kind: system',
      '  - name: system',
      '    role: system-runtime',
      '    kind: system',
      '  - name: agent',
      '    role: automation',
      '    kind: system',
      '',
    ].join('\n'),
    'utf8',
  );
  return root;
}

describe('member aliases & system inbox (Option A)', () => {
  let root;

  beforeEach(() => { root = makeTmpRepo(); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it('resolves conceptual aliases with or without @ prefix', () => {
    assert.equal(resolveMemberAlias(root, 'system'), 'system');
    assert.equal(resolveMemberAlias(root, '@curator'), 'system');
    assert.equal(resolveMemberAlias(root, '@lead'), 'jimin');
    assert.equal(resolveMemberAlias(root, 'operator'), 'jimin');
    assert.equal(resolveMemberAlias(root, '@all'), '@all');
    assert.equal(resolveSystemMember(root), 'system');
  });

  it('detects circular aliases in resolveMemberAlias and validateMembersAliasesConfig', () => {
    writeFileSync(
      resolve(root, 'content/vocab/members.yml'),
      [
        'aliases:',
        '  a: b',
        '  b: a',
        'members:',
        '  - name: jimin',
        '    role: team-lead',
        '',
      ].join('\n'),
      'utf8',
    );
    assert.throws(() => resolveMemberAlias(root, 'a'), /Circular member alias/);
    const doc = parseYaml(readFileSync(resolve(root, 'content/vocab/members.yml'), 'utf8'));
    const issues = validateMembersAliasesConfig(doc);
    assert.ok(issues.some((i) => i.level === 'error' && /circular/i.test(i.message)));
  });

  it('routes flagKnowledgeGap to curator -> system and surfaces in loop brief for @lead/@operator only', () => {
    const { item, path } = flagKnowledgeGap({
      repoRoot: root,
      from: 'minjun',
      title: 'Stale onboarding doc',
      kind: 'stale-doc',
      target: 'docs/ONBOARDING.md',
      observed: 'Old step mentioned.',
    });
    assert.equal(item.workspace, 'system');
    assert.equal(item.metadata.x_system_command, 'curate-knowledge');
    assert.ok(path.includes('workspace/system/inbox/open/'));

    const leadBrief = buildLoopBrief(root, { member: 'jimin', today: '2026-12-07' });
    assert.equal(leadBrief.system_inbox_member, 'system');
    assert.equal(leadBrief.system_inbox_open.length, 1);
    const rendered = formatLoopBrief(leadBrief);
    assert.ok(rendered.includes('System inbox (system: 1 open — ./hey inbox list --workspace system)'));

    const memberBrief = buildLoopBrief(root, { member: 'minjun', today: '2026-12-07' });
    assert.equal(memberBrief.system_inbox_open.length, 0);
  });

  it('rebinds aliases.lead and aliases.operator on init while keeping owner: team on core docs', () => {
    const initRoot = mkdtempSync(join(tmpdir(), 'hey-alias-init-'));
    try {
      mkdirSync(resolve(initRoot, 'content/vocab'), { recursive: true });
      mkdirSync(resolve(initRoot, 'content/decisions'), { recursive: true });
      mkdirSync(resolve(initRoot, 'workspace/lead/inbox/open'), { recursive: true });
      mkdirSync(resolve(initRoot, 'workspace/member/inbox/open'), { recursive: true });
      mkdirSync(resolve(initRoot, 'workspace/system/inbox/open'), { recursive: true });
      writeFileSync(
        resolve(initRoot, 'content/vocab/members.yml'),
        [
          'aliases:',
          '  system: system',
          '  curator: system',
          '  lead: lead',
          '  operator: lead',
          'members:',
          '  - name: lead',
          '    role: team-lead',
          '  - name: member',
          '    role: team-member',
          '  - name: team',
          '    role: shared',
          '    kind: system',
          '  - name: system',
          '    role: system-runtime',
          '    kind: system',
          '',
        ].join('\n'),
        'utf8',
      );
      writeFileSync(
        resolve(initRoot, 'content/decisions/decision_core.md'),
        '---\nid: decision_core\ntype: decision\ntitle: Core ADR\ncreated_at: 2026-01-01\nupdated_at: 2026-01-01\ndecision_status: accepted\nowners:\n  - team\n---\n',
        'utf8',
      );

      applySetup(initRoot, {
        mode: 'init',
        member: 'jimin',
        role: 'pm',
        lang: 'ko',
        tone: 'balanced',
        tz: 'Asia/Seoul',
        pruneStarters: true,
        syncReposVocab: false,
        scanSiblings: false,
      });

      const updatedVocab = parseYaml(readFileSync(resolve(initRoot, 'content/vocab/members.yml'), 'utf8'));
      assert.equal(updatedVocab.aliases.lead, 'jimin');
      assert.equal(updatedVocab.aliases.operator, 'jimin');
      assert.equal(updatedVocab.aliases.system, 'system');
      assert.ok(readFileSync(resolve(initRoot, 'content/decisions/decision_core.md'), 'utf8').includes('- team'));
    } finally {
      rmSync(initRoot, { recursive: true, force: true });
    }
  });
});
