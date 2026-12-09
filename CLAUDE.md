# Oxygen Pi System — a lightweight Windows coding agent for small models and small budgets

## Overview
A distribution of the open-source coding agent pi, tuned for small models, with skills for its bundled tools and a Windows installer. It targets air-gapped Windows 11 PCs with Git Bash and an in-house vLLM model; the bundle is fetched and packaged on an internet PC and installed offline.

## Repository layout
- `/installer` — install, Tweak and component-selection TUIs (Node logic); `installer/oxy-tui` is the Ratatui screen program
- `/agent` — pi extensions, AGENTS.md, prompts, the skill library, templates
- `/scripts` — fetch, package, configure and verify the bundle
- `/tests` — unit, E2E (mock LLM), installer sandbox, captures, skill and scenario measurements
- `/docs` — specs (`*-spec.md`), the development process and board, guides
- `/manifest`, `/config`, `/wrappers`, `/ci` — tool lock, themes and config, launch wrappers, parked CI workflows
- `/.claude` — project agents, skills and rules; salvia packs are linked in from `/.salvia` (see `.claude/rules/salvia/core/salvia-system.md`)

## References
| Question | Document |
|----------|----------|
| Fixed constraints, data flow, commit convention | [project-constraints.md](.claude/rules/project-constraints.md) |
| Workspaces, installed packs, gate commands | [salvia.json](.claude/salvia.json) |
| Setting up, updating or changing salvia; checking salvia.json | [salvia-manage](.claude/skills/salvia-manage/SKILL.md) · `bash .salvia/scripts/salvia-sync.sh --validate` |
| Authoring or editing an agent, skill, or hook | [claude-authoring-conventions.md](.claude/rules/salvia/core/claude-authoring-conventions.md) · [subagent-contract.md](.claude/rules/salvia/core/subagent-contract.md) |

## Prohibited
Never modify this document without the user's explicit permission or instruction.
