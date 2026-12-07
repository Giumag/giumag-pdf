# Dependency maintenance

The pnpm lockfile is mandatory. CI installs with `pnpm install --frozen-lockfile` and validates Web/PWA on Linux and Windows. Do not remove the lockfile or bypass installation failures.

The Security Audit workflow runs for pull requests, pushes to main, daily at 05:37 UTC, and on manual dispatch. It audits both production and the full npm dependency graph, including low-severity findings. An audit failure or registry failure must be investigated; do not ignore advisory IDs simply to make the check pass. A clean pnpm audit does not replace GitHub Dependabot alerts, CodeQL or native dependency checks.

Dependabot is configured for weekly npm/pnpm workspace and GitHub Actions updates. Related React runtime/type packages and Capacitor platform packages are grouped before generic development patches. Grouping reduces split updates but does not guarantee identical resolved versions. Major upgrades still require dedicated review and native migrations must be validated independently. The client unit suite verifies that installed React and React DOM runtime versions match exactly. Review React type compatibility and the coordinated Capacitor platform versions before merging. Security alerts and security updates must be enabled in repository settings. Do not automatically merge dependency PRs. Verify CI, security audit and applicable preview checks before squash merge. Test browser/PWA behavior when the dependency change may affect it.

## Temporary overrides

Review the overrides in `pnpm-workspace.yaml` during dependency updates and at least monthly. Check upstream manifests and advisories, remove an override in an isolated branch when the parent dependency resolves a safe compatible version, regenerate the lockfile, and rerun audits, CI and relevant smoke tests. In particular, the workbox-build glob override crosses major versions and needs explicit PWA/offline verification. The existing xcode UUID override also requires native compatibility verification before removal.

## Repository settings

Configure the main branch ruleset to require pull requests and these observed job names once their checks have reported successfully: `web`, `web-windows`, `dependency-audit`, `dependency-review`, `browser-smoke`, `compression-cross-browser (firefox)` and `compression-cross-browser (webkit)`. Preserve existing required checks and restrict force pushes/deletions. Required status checks are repository settings, not automatically changed by workflow edits; verify the active ruleset in GitHub before relying on enforcement. Do not require approvals that a solo maintainer cannot obtain. Keep CodeQL and Dependabot alerts enabled if available; check their dashboards separately.

Scheduled GitHub Actions runs can be disabled after 60 days without activity on public repositories; check the workflow status during maintenance. Notifications for failed workflows must be enabled for maintainers. No PDF documents or personal information are needed for dependency audits.

The Web/PWA CI, browser smoke, security audit and dependency review workflows cancel superseded runs of the same pull request. Pushes to `main`, scheduled audits and manual runs retain independent concurrency groups; test coverage, audit severity and permissions remain unchanged.
