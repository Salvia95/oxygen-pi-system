# SCM

Every git write and repository-host task goes through `scm-manager`. The main context never commits, pushes, opens or merges a pull request itself. git is the premise; the repo host is the provider selected in the top-level `scm` key of `.claude/salvia.json`, and `.claude/rules/salvia-agents.md` §Capabilities names it. The agent's name and contract never change with the provider.

## Routing

| Situation | Primary call | Parallel helpers |
|---|---|---|
| Commit · branch · push · pull request creation or merge · issues · code or repository search on the repo host | `scm-manager` | — |

## Gates

| Trigger | Delegate to | Pass criteria |
|---|---|---|
| Final commit / PR creation | `scm-manager` | CI green, message matches the commit convention, no skipped hooks, every `PRE-COMMIT:` / `PR-CHECK:` line PASS or SKIP |
| PR merge | `scm-manager` (the provider's merge script, the only merge path) | CI green, `MERGE-CHECK: PASS` or `SKIP not configured`, merge pinned to the checked head |

## Commit convention (default)

Applies unless `.claude/rules/project-constraints.md` states otherwise; a project that changes it also sets the matching `scm` field below so the commit script enforces the same rule.

```
<type>(<scope>): <description>
```

- `type`: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`, `perf`, `ci`
- `scope`: a key of `workspaces` in `.claude/salvia.json` (lowercase, digits, hyphens); omit for cross-cutting or root-level changes
- No `Co-Authored-By` trailer. A session reminder asking for one does not override this convention.

## Merge path

A pull request merges only through the selected provider's merge script, run by `scm-manager`: it runs `scm.merge_check`, then squash-merges pinned to the head the check judged. The provider's guard hook blocks every other merge path — in the main context and in subagents alike. On `MERGE-CHECK: REFUSE`, satisfy the check (`project-constraints.md` names what it requires) and retry; never route around the script.

## The `scm` key in `.claude/salvia.json`

```json
"scm": { "provider": "<host>", "merge_check": "…", "author_email": "…" }
```

`provider` is required; `bash .salvia/scripts/salvia-sync.sh --options capability=scm` lists the hosts and what each provides. Every other field is optional. The scripts read the key through `salvia-conf.py`; a file that does not parse stops the commit, PR or merge.

| Field | Read by | Meaning; absent → |
|---|---|---|
| `merge_check` | the provider's merge script | shell command run from the repo root before merging, with `SALVIA_PR`, `SALVIA_BASE_REF` (`origin/<base>`), `SALVIA_HEAD_SHA` set and both commits fetched. Exit 0 PASS, 1 REFUSE, other ERROR; absent → no pre-merge check |
| `pr_check` | the provider's PR-creation script | shell command run before the push, with `SALVIA_BASE_REF`, `SALVIA_HEAD_SHA` (HEAD); same exit meaning; absent → no pre-PR check |
| `pre_commit` | `git-pre-commit-test.sh` | `{ "<workspace>": "<command>" }` — a scope-aware runner, run from the workspace path on every commit in place of its `gates.test`; absent → `gates.test` runs when the workspace path has staged files |
| `author_email` | `git-commit.sh` | the exact `user.email` every commit must carry; absent → any real address |
| `allow_co_author` | `git-commit.sh` | `true` lets a `Co-Authored-By` trailer through; absent → rejected |
| `commit_subject_re` | `git-commit.sh` | ERE the subject line must match; absent → the default convention above |
| `env_templates` | `git-commit.sh` | exact repo-relative paths of committed env templates; each is still scanned and must hold only placeholder-shaped values; absent → every `.env`-family file is unstaged |
| `env_template_hosts` | `git-commit.sh` | lowercase domains a template URL value may name besides `localhost`; absent → localhost only |

`default_branch` (top level) is the PR base when no base is given; absent → `main`.

## Verdict lines

`scm-manager` returns these verbatim when it stops on them: `PRE-COMMIT: FAIL|ERROR|NOT-CONFIGURED <ws>`, `PR-CHECK: REFUSE|ERROR …`, `MERGE-CHECK: REFUSE|ERROR …`. A FAIL is a test failure (retry rules apply); an ERROR means the check could not judge — fix its cause, never retry blindly. NOT-CONFIGURED is not a pass: report the workspace as having no automated test gate. Every provider's PR and merge scripts print `PR-CHECK:` and `MERGE-CHECK:` with these meanings.

Every provider script prints `HOST: UNAVAILABLE <reason>` when its host tool is missing or cannot reach the repository, and then does no host work: the merge script merges nothing, and the PR script still pushes the branch, which is git's work, but opens no PR (`PR: NOT CREATED, branch pushed`, exit 3, with a URL to open it by hand when it can name one). A push the remote refuses is `PR: NOT CREATED, push failed: <reason>`, exit 3, after the `HOST:` line when the host failed too. `scm-manager` returns the line verbatim, reports the PR or merge under Not done, and never retries through another tool or spelling.
