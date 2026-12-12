# Repository rulesets

`main-protection.json` is the ruleset for the default branch. Import it in
**Settings → Rules → Rulesets → New ruleset → Import a ruleset**.

Import it only **after** the PR that adds `.github/workflows/codeql.yml` and
`security.yml` has merged and the first CodeQL run on `main` has finished.
The code scanning rule blocks every PR while CodeQL is "not configured".

What it enforces on `main`:

| Rule | Why |
|---|---|
| PR required (0 approvals) | Solo maintainer can't approve their own PR; raise to 1 when a second reviewer joins |
| Conversations resolved | Review comments can't be skipped |
| Status checks: `Dependency review`, `Trivy scan`, `Trivy image scan` | Vulnerable/malicious deps, leaked secrets, Dockerfile misconfig, image CVEs |
| Code scanning: CodeQL, block on errors and high+ security alerts | SAST for Actions, Python, JS/TS |
| No deletion, no force push | History protection |
| Bypass: repo admins, via PR only | Escape hatch if a scanner is broken; direct pushes stay blocked |

These checks run on every PR (no path filters), so docs-only PRs are never stuck
waiting for a check that doesn't run. If you rename a job in `security.yml`,
update the matching context here and in the live ruleset.
