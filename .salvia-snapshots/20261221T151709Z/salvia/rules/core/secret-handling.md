# Secret Handling

Applies to the main context AND every sub-agent. A secret value printed to any command output lands in the session transcript permanently — treat that as a leak, even in a private/internal session.

**Secret** = API key, token, service-role / JWT key, password, webhook URL (token sits in the path), connection string, private key — and any file that stores one (`.env`-family, `*.pem`, `id_rsa`, credential files, and logs that echo request URLs).

## Rules

1. **Never emit a secret value** — not via `echo`/`printf`, not by dumping a file, not "just once to check it".
2. **Never `cat`/`tail`/`head`/`less`/`strings` a secret-bearing file.** Read it through a filter that strips the secret before anything reaches stdout: `grep -v <token>`, or `awk`/`sed` selecting only known non-secret fields. A Bash hook blocks unfiltered dumps of `.env`/key files — do not work around it.
3. **Never hand-roll a "print the redacted value."** A wrong field index prints the secret. Do not print even a masked form.
4. **Verify by PROPERTY, never by value:**
   - *Does it work?* — HTTP status (`curl -o /dev/null -w '%{http_code}'`), a returned row count, a service answering.
   - *Right kind?* — string length, or a single grep-extracted non-secret claim (e.g. a JWT `role`/`ref` decoded from the payload — never the signature segment).
   - *Right file?* — mode/owner, key presence by name.
5. **Keep secrets out of the shell surface.** Hold the value in a variable, pipe it straight into the consumer with output redirected (`… "$VAR" … >/dev/null 2>&1`), then `unset`. Never put a secret on a command line that hits shell history — use `read -rs`, an editor edit, or `gh secret set` stdin (never `--body`).
6. **A file that MIGHT hold a secret** (a log, a shared config) is read with a filter first (`grep -v` the token, webhook host, `key`, `secret`, or select only the needed lines) — never an unfiltered `tail`/`cat`.
7. **Never commit a secret.** No secret value in source, a fixture or a committed config file, and no file that holds one staged; a committed env template holds placeholder values only. Code reads a secret from the environment or from a config file that is not committed.

## On a suspected exposure
If a secret reaches any output/log/transcript, treat it as compromised: **rotate** it (delete + recreate at the source), update every consumer, and purge the leaked lines. A code fix that stops future logging does NOT un-leak an already-exposed value.

---

SoT for this rule; agents that touch secrets cite `.claude/rules/salvia/core/secret-handling.md`. Mechanical backstop (all agents): `.salvia/packs/core/hooks/guard-secret-output.sh` blocks unfiltered dumps of `.env`/private-key files — but it cannot catch a wrong redaction index or a secret hiding in a `.log`; those are on you (no hand-rolled redaction; filter a file that might hold a secret).
