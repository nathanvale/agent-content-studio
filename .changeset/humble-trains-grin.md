---
agent-content-studio: minor

---

Added `agent-content-studio doctor`, which reports whether this Mac can make and keep Artifacts. Doctor writes none of its own state; `mise ls`, which the `tools.pinned` check runs, records the repository's mise config under mise's own `tracked-configs` state folder, and no mise setting turns that off.

It runs the repository's own Setup checks, `tools.pinned` (mise tools match their pins) and `packages.locked` (the root's direct packages match bun.lock), in dependency order. A check whose requirement is neither pass nor warn reports unknown, waiting on that check. Doctor returns the worst status: exit 0 for pass, warn or not set up; 3 (`DOMAIN_SETUP_CHECK_FAILED`) for fail; 75 (`TRANSIENT_NOT_STARTED`) for unknown. `--verbose` shows passing checks too.

Known gaps: at exit 75 the `--json` result carries no data, because the kernel lets no retryable result carry data, so the message names each check that is not passing. A `setup` repair names `agent-content-studio setup`, which arrives with #52; until then that command does not exist. `packages.locked` reports unknown for a root dependency declared as `workspace:`, `link:` or `file:`, which it cannot compare.
