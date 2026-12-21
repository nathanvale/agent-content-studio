---
agent-content-studio: minor
---

Added `mise run setup`, the one command that starts a fresh clone. It ran `mise install`, then `bun install --frozen-lockfile`, then `agent-content-studio setup` with the arguments it was given, `--help` included. mise itself dropped the first `--` and read a `:::` before that `--` as the start of another task; every other argument passed through unchanged. The command needed only mise: bun could be missing when it started, mise auto-install could be off, and it worked from any folder of the checkout without a `mise trust` prompt. A failing step stopped it with that step's exit code, Setup's own included. The install steps wrote to stderr, so stdout held only what Setup printed.

Recorded wrangler's dependency lock beside `.config/mise.lock`, so `mise install` with mise's own npm installer no longer added it to a fresh clone.
