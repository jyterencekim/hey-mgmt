---
id: playbook_deploy
type: playbook
title: Deploy
owner: lead
updated_at: 2026-09-03
sources:
  - kind: doc
    ref: "workspace/lead/memory/feedback_push_hazard.md"
    title: original pitfall
x_procedure_graph:
  schema: procedural-graph/v0
  nodes:
    - {id: start, kind: start}
    - {id: push, kind: action, tool: git push}
    - {id: end, kind: end}
  edges:
    - {src: start, rel: LEADS_TO, dst: push, guidance: push it}
    - {src: push, rel: LEADS_TO, dst: end, guidance: done, evidence: ["mem:lead/feedback_push_hazard"]}
---
