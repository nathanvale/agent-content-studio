---
agent-content-studio: minor
---

Doctor reports two more Setup checks. `studio.signed-in` (network), supplied by the Studio Adapter, runs only `nlm login --check` with headless sign-in refresh turned off: an expired or missing NotebookLM sign-in fails with a person repair, and a timeout or an unreachable NotebookLM gives unknown with a wait repair (exit 75). `publish.ready` shows not set up, with a none repair, until a Publish Adapter is configured, so Doctor still exits 0 without Publish.
