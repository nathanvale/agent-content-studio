---
agent-content-studio: minor

---

Added `agent-content-studio doctor`, which reports whether this Mac can make and keep Artifacts and changes nothing. It runs the repository's own Setup checks, `tools.pinned` (mise tools match their pins) and `packages.locked` (installed packages match bun.lock), in dependency order and returns the worst status: exit 0 for pass, warn or not set up, 3 (`DOMAIN_SETUP_CHECK_FAILED`, with every check in the data) for fail, and 75 (`TRANSIENT_NOT_STARTED`) for unknown. A check whose requirement is not passing reports unknown, waiting on that check. `--verbose` shows passing checks too.
