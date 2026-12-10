---
id: goal_team-os-adoption
type: goal
title: Adopt hey-mgmt as the Shared Team Operating System
created_at: '2026-11-05'
updated_at: '2026-12-10'
status: active
owner: lead
area: Team
target_date: '2026-12-31'
definition_of_done:
  - id: member-profiles-configured
    kind: qualitative
    criterion: "Every active team member has a configured .env (MEMBER) and workspace/<member>/profile.md."
    verification: "Verify workspace/<member>/profile.md exists for every active member in content/vocab/members.yml."
    status: open
  - id: clean-validation
    kind: qualitative
    criterion: "All active initiatives and tasks pass ./hey validate with zero errors."
    verification: "./hey validate exits 0 across content/."
    status: open
  - id: shared-ceremonies
    kind: qualitative
    criterion: "Weekly /sync and daily /morning ceremonies run against shared Markdown artifacts."
    verification: "Confirm weekly iteration logs and daily member logs reference shared content/ artifacts."
    status: open
tags:
  - Operations
  - Onboarding
entities:
  - HeyMgmt
  - Board
relations:
  - type: advanced_by
    target: initiative_team-workspace-onboarding
sources:
  - type: doc
    ref: ARCHITECTURE.md
    note: Portable core and optional periphery contract
---

## Outcome

Establish `hey-mgmt` as the single source of truth for goals, initiatives, tasks, decisions, meetings, playbooks, and knowledge notes across the team.
