---
agent-content-studio: minor
---

`artifact make` and `artifact promote` now have a real Sign-in Adapter for NotebookLM. It asks nlm the same question as Doctor, `nlm login --check`, through the same reader, so the two cannot disagree. An expired or missing sign-in is refused before any Studio Job starts, and the repair names `agent-content-studio setup`. When nlm proves neither (this Mac is offline, nlm runs past its time limit, or the saved sign-in is for an account other than the `studio-account` Setting), the command stops with that cause instead of calling the sign-in expired.

The Studio Adapter still arrives in a later release. Until then both commands name it as the missing Adapter and nlm is not started.
