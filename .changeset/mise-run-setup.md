---
agent-content-studio: minor
---

Add `mise run setup`, the one command that starts a fresh clone: it runs `mise install`, then `bun install --frozen-lockfile`, then `agent-content-studio setup` with every argument passed through unchanged, so `mise run setup plan` and `mise run setup --no-input` work. It needs only mise: bun may be missing when it starts, mise auto-install may be off, and it runs from any folder of the checkout without a `mise trust` prompt. A failing step stops it with that step's exit code, Setup's own included. The install steps write to stderr, so stdout holds only what Setup prints.
