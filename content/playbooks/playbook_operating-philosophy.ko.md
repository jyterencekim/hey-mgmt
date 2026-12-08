---
id: playbook_operating-philosophy-ko
type: playbook
title: "운영 철학: 이 시스템이 존재하는 이유"
created_at: '2026-03-06'
updated_at: '2026-12-08'
playbook_version: 2.2.0
owner: team
status: active
tags:
  - Operations
  - Product
relations:
  - type: supports
    target: playbook_operating-philosophy
  - type: supports
    target: playbook_golden-principles
  - type: supports
    target: decision_adr-goal-as-seventh-type
  - type: supports
    target: decision_adr-three-layer-task-timeline
sources:
  - kind: doc
    ref: content/playbooks/playbook_operating-philosophy.md
    title: "Operating Philosophy: Why This System Exists"
  - kind: doc
    ref: content/decisions/decision_adr-goal-as-seventh-type.md
    title: "ADR: Add goal as the 7th artifact type"
  - kind: doc
    ref: content/decisions/decision_adr-three-layer-task-timeline.md
    title: "ADR: Three-layer task timeline"
---

# 운영 철학: 이 시스템이 존재하는 이유

Golden Principles는 지식 베이스를 깔끔하게 유지하는 기준이다. 이 문서는 왜 이 저장소가 필요한지, 그리고 일이 어떻게 흘러가면 좋은지를 설명한다.

## 선언문

이 저장소는 팀의 일을 위한 운영체제다. 무엇이 끝났는지, 무엇이 진행 중인지, 다음에 무엇을 해야 하는지, 누가 책임을 지는지가 여기에 담긴다.

공유 계약은 마크다운 아티팩트 + 프런트매터 + 관계 + git 히스토리다. 에이전트, CLI, 에디터, 대시보드 같은 주변 도구는 교체할 수 있다.

공유 진실과 개인 인터페이스는 분리된다. 각자 다른 도구와 에이전트를 쓰더라도 모두가 같은 계약을 읽고 쓴다.

## 원칙 1: 공유 장부, 개인 에이전트 (최소·스타일 중립 프로토콜)

> 단일 도구 강요 대신, 개인별 에이전트가 같은 장부를 쓰게 하자.

모든 구성원이 하나의 도구나 에이전트 진입점에만 묶일 필요는 없다. 각자의 에디터, CLI, 데스크톱 AI 앱, 웹 보드를 쓰되 `content/`의 동일한 마크다운 계약을 읽고 쓴다.

- **진입점 비강제 & 최소 프로토콜:** 개인의 작업 도구나 시간 배분 방식을 강제하지 않고, 협업에 꼭 필요한 인터페이스와 계약만 최소 프로토콜로 보장한다.
- **3계층 경계 명시:**
  1. **Layer 1 (코어 계약):** `content/`의 7가지 정본 아티팩트(`goal`, `initiative`, `task`, `decision`, `meeting`, `playbook`, `note`)와 `content/vocab/` 통제 어휘.
  2. **Layer 2 (운영 원장):** `workspace/{member}/` 아래 `inbox/`, `logs/`, `focus/`, `questions/`, `tacit/` 같은 개인 연속성 및 원시 입력 원장.
  3. **Layer 3 (파생 투영):** `index/`, `.hey/catalog.sqlite`, `.kg/graph.sqlite` 등 언제든 지우고 결정론적으로 재구축할 수 있는 인덱스·지식 그래프.
- **팀 기준(Dogma)과 개인 노하우(Know-how) 분리:** 모든 구성원과 에이전트가 지켜야 할 필수 불변식과 스키마(`MUST`)는 공유 플레이북·ADR로 고정하고, 시간 블록이나 집중 요령 같은 개인 노하우는 자발적 공유 영역으로 남긴다.

## 원칙 2: 고정된 리듬과 3계층 작업 모델

> 사람은 일 크기와 시간 추정이 서툴다. 주기는 고정하고 일을 그에 맞춰 쪼개자.

전략과 결과, 실행을 섞지 않기 위해 작업을 세 층위로 나눈다.

1. **`goal` = 결과 (인간 전용 작성).** 측정 가능한 목표 또는 정성적 핵심 가치(`target`, `metric`, `target_date` 선택). 목표 간 중첩은 허용하지 않는다.
2. **`initiative` = 전략.** 완료 조건(`definition_of_done`)을 갖춘 다월·다태스크 단위이며, `contributes_to`로 목표에 연결된다. 주간 이터레이션에는 직접 넣지 않는다.
3. **`task` = 실행.** 1주 이터레이션(`iteration: YYYY-WNN`) 안에 끝낼 수 있는 구체적 산출물이다. 더 크면 쪼개고, `child_of`로 이니셔티브에 연결한다.

고정 주간 리듬과 함께 **3계층 태스크 타임라인**(`decision_adr-three-layer-task-timeline`)을 따른다.

- `due_date`: 외부 약속·출시 등 실제 하드 데드라인(알람 및 일간 트리아지 대상).
- `iteration`: 주간 커밋먼트(멤버당 상한 10개, 3회 이상 이월 `x_slip_count >= 3` 시 재범위화 또는 아카이브 결정 필수).
- `x_planned_date`: 이터레이션 내 요일별 가벼운 실행 일정.

## 원칙 3: Inbox 우선의 혼란 격리

> 혼란은 inbox에 가두고, 분류는 에이전트가 하게 하자.

새 요청, 버그 리포트, 거친 아이디어, Slack 스레드 같은 원시 입력은 먼저 `inbox/`로 보낸다. 에이전트가 분류·태깅·연결 후 `content/`로 승격하거나 폐기한다. 사람은 원시 노이즈 대신 정리된 결과를 검토한다.

**흐름:** Raw input → `inbox/` → AI triage → `content/` (또는 폐기)

## 원칙 4: 저장소에 지시하는 것은 우리 자신을 가르치는 일이다

> 레포에 지시를 쓰는 일 = 팀의 학습을 기록·가속하는 일.

플레이북, 결정 문서, 태스크는 팀의 교훈을 축적한다. 아티팩트를 고치면 사람과 에이전트의 실행 품질이 함께 올라간다.

- **컨텍스트 오염 비대칭성(Context Poisoning Asymmetry):** 오래되거나 서로 충돌하는 문서는 사람보다 AI 에이전트의 출력 품질을 훨씬 치명적으로 떨어뜨린다. 동작·정책이 바뀌면 같은 작업에서 규범 아티팩트를 함께 갱신하고(`playbook_governing-artifact-maintenance`), 스코프 밖 문서 드리프트는 `./hey inbox flag-gap`으로 위임한다.
- **구체적 마감과 폐루프 회고:** 일간 마감(`/night`)에서는 다음 날 바로 착수할 동사형 첫 행동 1줄(헤밍웨이 브리지)을 남긴다. 주간 회고(`/iteration-close`)에서는 2주 이상 반복 이월된 태스크의 원인을 언어화하고 관련 규칙·플레이북 1~2건을 실제로 패치하거나 `flag-gap`을 등록한다.

## 원칙 5: 결정론적 하한선과 인간 판단 상한선

> 기계가 판별할 수 있는 검증은 하한선(Floor)으로 자동화하고, 인간의 인지는 판단과 비가역 승인(Ceiling)에 집중한다.

- **결정론적 하한선 (`MUST`):** 스키마 검증(`./hey validate`), 린트, 테스트, 불변식 체크, 시크릿 가드(`./hey security check`)처럼 기계가 판별할 수 있는 검증은 파이프라인으로 자동화해 기본 품질을 고정한다.
- **인간 판단 상한선 (`SHOULD`/`MUST`):** 인간의 인지 자원은 아키텍처 적합성, 비즈니스 맥락, 트레이드오프, 원류 질문, 그리고 **비가역 실행 승인(Change Authority)**(프로덕션 배포, 자금 이동, 대외 합의, 인간 전용 `goal` 설정)에 집중한다.
- **안전 경계:** 자동 검증 통과는 최소 하한선을 보장할 뿐이며, 라이브 안전성이나 비가역 실행에 대한 인간 승인을 대체하지 않는다.

## 원칙 6: 명령 없는 실행 — 에이전트 대행, 외부 크론, 패시브 스킬

> 수동 명령 입력을 폐기하고, 주기와 맥락에 따라 실행 경로를 분리한다.

사람이 CLI 플래그나 슬래시 커맨드를 외워 치게 만들면 결국 워크플로우를 쓰지 않게 된다. 실행은 주체와 시점에 따라 나눈다.

- **사람의 직접 명령 호출 폐기 (`MUST`):** 사람은 자연어로 의도만 전달하고, 개인 AI 에이전트가 뒤에서 `./hey` 명령을 결정론적 바닥으로 대신 호출한다(`AGENTS.md`).
- **주기적 외부·팀 작업의 공유 크론 분리 (`MUST`):** 외부 채널 모니터링이나 팀 공통 루틴(외부 활동 수집, 아침·저녁 브리핑, 주기적 인덱스·KG 동기화)처럼 정해진 시간에 돌아야 하는 작업은 정적 `mgmt` 코어 바깥의 상시 에이전트(`agent-runtime` 호스트) 크론 작업으로 실행한다.
- **상황별 로컬 규칙의 패시브 스킬화 (`MUST`):** 작업 중 맥락에 따라 발동해야 하는 로컬 규칙(`where-am-i`, `explanatory-integrity`, `tacit-distill`, `upstream-questions`, `update-task-tree`, `doc-sync-gate`)은 별도 호출 없이 항상 켜진 **패시브 스킬**로 자동 실행한다.

## 원칙 7: 공개 문서 원장 — 민감 정보 건별 확인과 공공재 아티팩트

> 저장소는 단순한 공용 문서 공간으로 유지하고, 민감한 맥락은 커밋 전 건별 확인으로 거르며, 아티팩트 잠금은 예외에만 명시한다.

`mgmt`는 결국 평문 문서 묶음(`Markdown + Git`)이다. 여기에 복잡한 열람·수정 권한(RBAC) 보안 장치를 얽기 시작하면 가벼운 문서 템플릿이 전혀 다른 중앙 통제 소프트웨어로 변질된다.

- **상시 공개 인터페이스 및 건별 확인·허용 (`MUST`):** `mgmt`에 커밋되는 모든 문서는 팀 내 공용 공개 인터페이스로 다룬다. 신규 합류 시(`BOOTSTRAP.md` Stage 2)부터 이를 명확히 안내하고 공개 기준(`ask-sensitive` 기본값)을 입력받는다. 에이전트는 민감 개인정보, 비공개 대화·DM, 기밀로 보이는 사안을 마주하면 반드시 먼저 묻고 건별로 명시적 허용(`--consent`)을 받은 내용만 공유 원장에 기록한다. 허용되지 않은 메모는 Git 추적에서 제외된 `workspace/<member>/local/`에 남기며, 시크릿·키 파일은 `./hey security check`가 차단한다.
- **공공재 아티팩트 및 예외적 명시 잠금 (`MUST`):** `content/`의 공유 아티팩트는 팀 전체의 공공재다(`owner`는 책임 주체를 뜻하며 기본 편집 장벽을 세우지 않는다). 잠금이 없는 아티팩트는 동료와 에이전트가 자유롭게 보완할 수 있으며, 수정 제한이 꼭 필요한 문서에만 프런트매터 `x_lock: owner-only` 또는 `x_lock: human-only`(인간 전용 `goal` 포함)를 명시한다.
