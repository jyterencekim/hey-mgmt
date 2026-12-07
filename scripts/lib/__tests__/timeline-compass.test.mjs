import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import {
  buildTaskCloseoutCompass,
  evaluateTurnCompass,
  mutateDailyPlan,
  readDailyPlanAndLog,
} from '../timeline-compass.mjs';

let tmpRoot;

function writeManifest(entries) {
  mkdirSync(resolve(tmpRoot, 'index'), { recursive: true });
  const lines = entries.map((e) =>
    JSON.stringify({
      created_at: '2026-11-01',
      updated_at: '2026-12-01',
      status: 'ready',
      priority: 'plan',
      owner: 'member',
      due_date: null,
      timeline_start: null,
      timeline_end: null,
      iteration: '2026-W49',
      planned_date: null,
      target_date: null,
      slip_count: 0,
      evergreen: false,
      tags: [],
      entities: [],
      relations_out: [],
      links_out: [],
      sources: [],
      hashes: { content_hash: 'h' },
      ...e,
    })
  );
  writeFileSync(resolve(tmpRoot, 'index/manifest.jsonl'), `${lines.join('\n')}\n`, 'utf8');
}

describe('timeline-compass: low-friction ## Plan and event-driven drift reminders', () => {
  beforeEach(() => {
    tmpRoot = resolve(tmpdir(), `test-timeline-compass-${Date.now()}-${Math.random().toString(36).slice(2)}`);
    mkdirSync(resolve(tmpRoot, 'content/vocab'), { recursive: true });
    writeFileSync(
      resolve(tmpRoot, 'content/vocab/members.yml'),
      'members:\n  - name: member\n    role: engineer\n  - name: lead\n    role: lead\n',
      'utf8'
    );
    writeManifest([
      {
        id: 'goal_reliability',
        type: 'goal',
        title: 'Improve Core Reliability',
        path: 'content/goals/goal_reliability.md',
        status: 'active',
        owner: 'lead',
      },
      {
        id: 'initiative_swap',
        type: 'initiative',
        title: 'Router Consolidation',
        path: 'content/initiatives/initiative_swap.md',
        status: 'active',
        owner: 'member',
        timeline_start: '2026-11-20',
        timeline_end: '2026-12-10',
        relations_out: [{ type: 'contributes_to', target: 'goal_reliability' }],
      },
      {
        id: 'task_swap_cutover',
        type: 'task',
        title: 'Consolidate Router UI/UX',
        path: 'content/tasks/task_swap_cutover.md',
        status: 'doing',
        priority: 'do',
        owner: 'member',
        iteration: '2026-W49',
        due_date: '2026-11-30',
        relations_out: [{ type: 'child_of', target: 'initiative_swap' }],
      },
      {
        id: 'task_apy_label',
        type: 'task',
        title: 'Place status badge after item name',
        path: 'content/tasks/task_apy_label.md',
        status: 'ready',
        priority: 'plan',
        owner: 'member',
        iteration: '2026-W49',
        target_date: '2026-12-05',
        relations_out: [{ type: 'child_of', target: 'initiative_swap' }],
      },
    ]);
  });

  afterEach(() => {
    rmSync(tmpRoot, { recursive: true, force: true });
  });

  it('mutates ## Plan cleanly: expands task_* IDs, deduplicates, checks off done items, and replaces open items while preserving [x]', () => {
    const added = mutateDailyPlan(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      add: ['task_swap_cutover', 'CloudWatch 알람 검증', 'task_swap_cutover'],
    });
    assert.equal(added.changed, true);
    assert.equal(added.plan.open_plan_items.length, 2);
    assert.equal(added.plan.open_plan_items[0].text, 'Consolidate Router UI/UX (`task_swap_cutover`)');
    assert.equal(added.plan.open_plan_items[1].text, 'CloudWatch 알람 검증');

    const checked = mutateDailyPlan(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      done: ['task_swap_cutover'],
    });
    assert.equal(checked.changed, true);
    assert.equal(checked.plan.done_plan_items.length, 1);
    assert.equal(checked.plan.open_plan_items.length, 1);

    // Replacing open items must preserve already-completed `- [x]` items
    const replaced = mutateDailyPlan(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      replace: ['task_apy_label'],
    });
    assert.equal(replaced.changed, true);
    assert.equal(replaced.plan.done_plan_items.length, 1);
    assert.equal(replaced.plan.open_plan_items.length, 1);
    assert.equal(replaced.plan.open_plan_items[0].text, 'Place status badge after item name (`task_apy_label`)');
  });

  it('fires First-Turn Anchor Gate at most once when ## Plan is empty, stays silent on normal turns, and fires Drift Compass only after >=3 turns and >=90m off-plan', () => {
    // 1. First turn of the day with empty ## Plan -> fires 🎯 anchor gate with timeline D-day
    const t1 = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T09:30:00+09:00',
      lang: 'ko',
      cause: '긴급 풀 상세 QA 스타일 수정',
      result: '필터 팝오버 패치 반영',
    });
    assert.equal(t1.triggered, true);
    assert.equal(t1.reason, 'first_turn_anchor_gate');
    assert.match(t1.compass_line, /🎯 오늘 앵커 미설정/);
    assert.match(t1.compass_line, /task_swap_cutover/);
    assert.match(t1.compass_line, /타임라인 12-10 · D-8/);

    // 2. Member locks Today Anchor -> confirms lock and resets off-plan streak
    mutateDailyPlan(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      add: ['task_swap_cutover', 'task_apy_label'],
    });
    const locked = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T09:32:00+09:00',
      lang: 'ko',
      planJustUpdated: true,
    });
    assert.equal(locked.reason, 'plan_updated');
    assert.match(locked.compass_line, /🎯 오늘의 앵커 고정됨/);

    // 3. Off-plan turn #1 (10:00) and #2 (10:40) -> completely silent
    const off1 = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T10:00:00+09:00',
      lang: 'ko',
      cause: '스킬 심볼릭 링크 정리',
      result: '중복 제거',
    });
    assert.equal(off1.compass_line, null);

    const off2 = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T10:40:00+09:00',
      lang: 'ko',
      cause: '백업 파일 정리',
      result: '정리 완료',
    });
    assert.equal(off2.compass_line, null);

    // 4. Off-plan turn #3 at 11:35 (>= 3 turns AND 95m >= 90m since 10:00) -> fires 🧭 Drift Compass
    const off3 = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T11:35:00+09:00',
      lang: 'ko',
      cause: '외부 질문 확인',
      result: '답변 초안 작성',
    });
    assert.equal(off3.triggered, true);
    assert.equal(off3.reason, 'sustained_off_plan_drift');
    assert.match(off3.compass_line, /🧭 타임라인 나침반: 최근 95분\(3턴\)/);
    assert.match(off3.compass_line, /Consolidate Router UI\/UX/);
    assert.match(off3.compass_line, /오늘 ## Plan에 편입할까요/);

    // 5. Cooldown guard: another off-plan turn 15m later stays silent
    const off4 = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T11:50:00+09:00',
      lang: 'ko',
      cause: '추가 확인',
      result: '완료',
    });
    assert.equal(off4.compass_line, null);

    // 6. Aligned turn resets off_plan_streak to 0
    const aligned = evaluateTurnCompass(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      now: '2026-12-02T13:10:00+09:00',
      lang: 'ko',
      task: 'task_swap_cutover',
      cause: '라우터 통합 구현',
      result: '컷오버 PR 생성',
    });
    assert.equal(aligned.compass_line, null);
    assert.equal(aligned.state.off_plan_streak, 0);
  });

  it('auto-checks ## Plan and surfaces Initiative timeline D-day + next anchor on task closeout', () => {
    mutateDailyPlan(tmpRoot, {
      member: 'member',
      today: '2026-12-02',
      add: ['task_swap_cutover', 'task_apy_label'],
    });

    const closeout = buildTaskCloseoutCompass(tmpRoot, {
      member: 'member',
      closedTaskId: 'task_swap_cutover',
      today: '2026-12-02',
      lang: 'ko',
    });

    assert.equal(closeout.auto_checked_plan, true);
    assert.equal(closeout.today_plan_done, 1);
    assert.equal(closeout.today_plan_total, 2);
    assert.match(closeout.compass_line, /Router Consolidation/);
    assert.match(closeout.compass_line, /목표 12-10 \(D-8\)/);
    assert.match(closeout.compass_line, /오늘 ## Plan 1\/2 완료/);
    assert.match(closeout.compass_line, /Place status badge after item name/);

    const daily = readDailyPlanAndLog(tmpRoot, 'member', '2026-12-02');
    assert.equal(daily.done_plan_items.length, 1);
    assert.equal(daily.open_plan_items.length, 1);
  });

  it('keeps stateless CLI ./hey where --no-snap strictly 1 line without compass noise', () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const heyPath = resolve(testDir, '../../hey.mjs');
    const out = execFileSync(
      'node',
      [
        heyPath,
        'where',
        '--member',
        'member',
        '--lang',
        'ko',
        '--cause',
        '무상태 포맷 확인',
        '--result',
        '단일 줄 유지',
        '--no-snap',
      ],
      { encoding: 'utf8' }
    ).trim();
    assert.equal(out.split('\n').length, 1);
    assert.equal(out, '**📝 한 줄 요약:** 무상태 포맷 확인 → 단일 줄 유지');
  });
});
