---
"agent-content-studio": patch
---

Pin the agent CLI kernel at fe1dd3a, whose state refusal messages cite the closure design instead of naming a person; the executable bundle is rebuilt. Without `--json`, a refusal now prints a `Repair:` line with its repair action after the message line on stderr.
