---
agent-content-studio: patch
---

A Run whose Studio Job was never created can start again with a changed Source or Settings, a listed Job whose key differs from the recorded one is refused with `DOMAIN_JOB_NOT_RECORDED`, and `DOMAIN_SETTINGS_CHANGED` now compares only the Setting names and values the Studio receives and names each change. `state report` lists a record stored under another key as unreadable and marks a change whose history cannot be read. A Source path with a quote or a leading dash is quoted in rerun commands.
