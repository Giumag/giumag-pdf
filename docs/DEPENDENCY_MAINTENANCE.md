# Dependency maintenance

The pnpm lockfile is mandatory. CI installs with `pnpm install --frozen-lockfile` and validates Web/PWA on Linux and Windows. Do not remove the lockfile or bypass installation failures.

The Security Audit workflow runs for pull requests, pushes to main, daily at 05:37 UTC, and on manual dispatch. It audits both production and the full npm dependency graph, including low-severity findings. An audit failure or registry failure must be investigated; do not ignore advisory IDs simply to make the check pass. A clean pnpm audit does not replace GitHub Dependabot alerts, CodeQL or native dependency checks.

Dependabot is configured for weekly npm/pnpm workspace and GitHub Actions updates. Development patch updates may be grouped; major updates are reviewed separately. Security alerts and security updates must be enabled in repository settings. Do not automatically merge dependency PRs. Verify CI, security audit and applicable preview checks before squash merge. Test browser/PWA behavior when the dependency change may affect it.

## Temporary overrides

Review the overrides in `pnpm-workspace.yaml` during dependency updates and at least monthly. Check upstream manifests and advisories, remove an override in an isolated branch when the parent dependency resolves a safe compatible version, regenerate the lockfile, and rerun audits, CI and relevant smoke tests. In particular, the workbox-build glob override crosses major versions and needs explicit PWA/offline verification. The existing xcode UUID override also requires native compatibility verification before removal.

## Repository settings

After CI has reported the checks successfully, configure the main branch ruleset to require pull requests and the CI web, CI web-windows and Security Audit dependency-audit checks. Preserve existing required checks and restrict force pushes/deletions. Do not require approvals that a solo maintainer cannot obtain. Keep CodeQL and Dependabot alerts enabled if available; check their dashboards separately.

Scheduled GitHub Actions runs can be disabled after 60 days without activity on public repositories; check the workflow status during maintenance. Notifications for failed workflows must be enabled for maintainers. No PDF documents or personal information are needed for dependency audits.
