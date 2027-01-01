# Personal Data

Applies to the main context AND every sub-agent. Personal data that reaches a command output, a report or a committed file is copied into the session transcript, git history or a shared doc, where it cannot be recalled — treat that as a leak.

**Personal data** = anything that identifies a person or is tied to one: name, email, phone, address, account or user id paired with its owner's data, IP address, resume, message or document text a person wrote, payment and health data, and any store, table, column, bucket or file that holds it. `.claude/rules/project-constraints.md` §Personal data names this project's holders; a holder it does not name is still personal when its content fits this definition.

## Rules

1. **Answer by property, never by record.** A count, a presence check, a length, a column list, a status code, an id without its owner's fields. When a record's content is the question, select only the fields the question needs, limit the rows, and report the field names and shape, not the values.
2. **Never dump a personal holder.** No unfiltered `SELECT *`, export, `cat` or log tail of a store, table, bucket or file that holds personal data. An error message can echo a row (a constraint violation's detail, a validation error): run such a probe where only the error code reaches the output.
3. **Never write personal data into a durable artifact** — a memory note or fragment, a traps doc, a PRD, ADR, BDR or CIR, a plan, a review or delivery report, a commit message, a PR or issue body, a code comment. Name the holder and the record id instead.
4. **Test data is synthetic.** Fixtures, seeds, snapshots, stories and captures use generated values in reserved forms (`example.com` addresses, the documented fictional number ranges). Never copy a production record into the repository, even trimmed or masked.
5. **Production personal data stays where it lives.** Copy no record to a local file, a worktree, a scratch dir or a log unless the task needs it; delete such a copy before the report and name the deletion in it. A browser session or a capture of a logged-in screen that shows a real person's data is not attached to a report.
6. **Egress is a decision.** A change that sends personal data to a party it does not reach today — an external API, a model provider, an analytics or log shipper — needs the notice and consent `project-constraints.md` §Personal data requires before the first send. Ask before running any test or measurement that sends real personal data out.
7. **Masking is not anonymizing.** A masked or hashed identifier that can be joined back to its owner is still personal data under every rule above.

## On a suspected exposure

If personal data reaches a transcript, a commit, a pushed branch or a shared doc, stop and tell the user: what was exposed, where, and since when. Never rewrite pushed history or delete a shared record on your own; the user decides the removal and whether notification duties apply.

---

SoT for this rule; agents that read or write personal data cite `.claude/rules/salvia/core/personal-data.md`. Secrets (keys, tokens, passwords) are `.claude/rules/salvia/core/secret-handling.md`. No hook blocks a breach of this rule: personal data has no reliable textual shape, so it holds only by the discipline above. `.salvia/packs/core/hooks/inject-personal-data.sh` injects this file into the built-in `Explore` and `Plan` agents, which load no rules.
