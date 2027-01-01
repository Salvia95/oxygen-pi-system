---
paths:
  - "**/docs/traps/**"
  - "**/reference/traps/**"
  - "**/references/*-traps.md"
---

# Traps Docs

A traps doc records the conditions under which a tool, environment or codebase silently misbehaves, and what to do then — what the code cannot show. Applies to every read and write of a traps doc or its index, by the main context and by any agent whose IN set names one.

## Where a trap goes

The trap follows its subject domain, never the person or agent that hit it.

| Subject | Directory |
|---|---|
| One workspace's code, build, tests, deploy | `<workspace path>/docs/traps/` (paths from `.claude/salvia.json`) |
| CI workflows, git, shell and CLI tools, the `.claude` harness, anything spanning workspaces | `<docs>/reference/traps/`, where `<docs>` is `docs.root` in `.claude/salvia.json`, default `docs` |

`project-constraints.md` may add domains (an infra directory, a database store); its map wins over this table.

## Unit traps

A trap that holds in every project that installs a skill or agent is a unit trap: a condition under which the unit itself misfires (a step that reports an empty result as success, an input it misreads, a tool its procedure trips on), or a trap of the stack or tool the unit covers. A condition under which an installed unit misfires only in this project is a project unit trap. A trap of this project's code or build that holds whichever unit meets it is a subject trap and goes to the table above.

| Unit | File |
|---|---|
| A skill | `.claude/skills/<name>/references/<name>-traps.md` |
| An agent in its own directory | `.claude/agents/<name>/references/<name>-traps.md` |
| A role salvia generates agents from | `<pack dir>/roles/references/<role>-traps.md` in salvia-agent-system, `<pack dir>` the pack's directory ([§Pack rule shape](salvia-system.md#pack-rule-shape)); sync writes it to `.claude/agents/<agent>/references/<agent>-traps.md` for each agent of that role and cites it in the agent's `## Traps`. Only traps common to the role go here |
| Any installed skill or agent, a project unit trap | `.claude/skills/<name>/references/project-traps.md`, `.claude/agents/<name>/references/project-traps.md` — a project file beside the links sync installs, kept by every sync, update and hold |

- The unit's core file (`SKILL.md`, the agent body) links its traps file and names when to read it. That link is the index; a unit traps file has no `README.md` row and no frontmatter.
- `project-traps.md` has no link from the core file: when a subagent starts, a hook names the project-traps files of the agent and of the skills its `skills:` preloads. The main context reads the `references/project-traps.md` of a skill or agent it is about to use, when that file exists.
- The file follows [§A traps file](#a-traps-file) and [§When to edit](#when-to-edit).
- A unit under `.salvia/` is never edited from a project session ([§Changing the system](salvia-system.md#changing-the-system)). Its unit trap is proposed upstream in `.claude/salvia-proposals.md` (`.claude/skills/session-retro/SKILL.md` §6); a part that holds only in this project goes to the unit's `project-traps.md`.

## Index

- Every traps directory holds a `README.md` index: one row per file in a `| File | Situations it covers |` table, the situations listed as short phrases separated by commas.
- `<docs>/reference/traps/README.md` also carries the domain map above, adapted to the project. Create it on the first trap.
- A new, renamed, split or deleted traps file updates its index row in the same change.

## A traps file

- One file per topic, about 10 KB at most. Past that, split by topic and give each part its own index row.
- **One section, one situation.** The heading names the situation; its first sentence states when the section applies.
- **One bullet, one trap.** The bullet carries the condition, the symptom, the cause, and the action or the command that checks it. A bullet that needs another bullet or another doc to be acted on is incomplete.
- **No provenance.** No task ids, PR numbers, session paths, dates, counts of how often it happened, or the agent that found it. No "see above".
- **Links are additions.** A link to the ADR or BDR behind a decision may follow; the bullet stays actionable with the link removed.
- **No identifier values.** No IPs, deployment ids, keys or account ids — say where to look the value up.
- **No rules.** A traps doc says "doing this breaks like this". A binding procedure lives in its rule or skill; point to it.
- Write in the language the project's docs use.

## When to edit

- Check the trap against the current code and config before writing it. A trap whose cause is already fixed is not written.
- Merge a new trap into the section it belongs to, never append by date. When a bullet already covers it, rewrite that bullet.
- When the cause disappears, delete the trap. Git keeps the history.
