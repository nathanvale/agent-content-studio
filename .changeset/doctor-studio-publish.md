---
agent-content-studio: minor
---

Doctor reports two more Setup checks. `studio.signed-in` (network), supplied by the Studio Adapter, runs only `nlm login --check` with headless sign-in refresh turned off. It is the one named exception to Doctor's no-writes rule: nlm rewrites its own saved sign-in cache while checking, and nothing changes in NotebookLM. The Setup check itself writes nothing. An expired or missing NotebookLM sign-in fails with a setup repair, or a person repair when this Mac has no usable screen, and a timeout or an unreachable NotebookLM gives unknown with a wait repair (exit 75). `publish.ready` shows not set up, with a none repair, until a Publish Adapter is configured, so Doctor still exits 0 without Publish.
