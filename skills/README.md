# Shared AI Skill Registry

Canonical skills live in this visible, agent-neutral `skills/<slug>/SKILL.md` directory. `.claude/skills` is a single directory symlink (`../skills`), and each skill is mirrored via relative symlink into `.agents/skills/<slug>` (`../../skills/<slug>`) so Claude Code, Codex, Antigravity, Gemini CLI, Cursor, and OpenCode load the exact same instructions.

Every repo-owned skill includes YAML frontmatter checked by `./hey validate` and indexed into the Knowledge Graph (`./hey graph build`):

```yaml
---
name: <slug>
description: <concise trigger & action, <= 25 words>
owner: <member-id | team>
applies_to: [<repo-or-domain>, ...]   # <= 12 words joined
updated: 'YYYY-MM-DD'
---
```
