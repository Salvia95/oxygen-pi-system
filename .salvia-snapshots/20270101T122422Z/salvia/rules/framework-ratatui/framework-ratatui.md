# ratatui Framework Pack

Applies to every workspace in `.claude/salvia.json` whose `framework` is `ratatui`. Agents and skills read the workspace path there; "the ratatui workspace" below means that path. Its skill reaches the workspace's generated agents as a preloaded skill.

## Pack premises

ratatui on the crossterm backend, one terminal guard that sets up and restores the terminal, one theme module, render tests on ratatui's `TestBackend`.

## Gates

| Trigger | Delegate to | Pass criteria |
|---------|-------------|---------------|
| A screen, widget, layout, theme or key map changed in a ratatui workspace | the workspace's implementer | A `TestBackend` render test (buffer assertions or a snapshot) covers each changed screen at the minimum supported size |

## Review catalog

| Axis | Read when the change | Doc |
|---|---|---|
| architecture | changes terminal setup or restore, the event loop, or moves state, I/O or drawing between the update and draw layers | `.claude/skills/ratatui-patterns/SKILL.md` §Terminal guard, §App structure, §Event loop |

## Direct-edit floor

A direct edit in a ratatui workspace (`.claude/rules/salvia/quality/quality.md` §Direct edits) also meets: terminal setup and restore stay in one guard; no I/O and no state mutation in a draw function; no color literal outside the theme module; text width measured by display width (`.claude/skills/ratatui-patterns/SKILL.md`).
