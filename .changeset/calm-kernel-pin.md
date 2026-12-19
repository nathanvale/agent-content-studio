---
"agent-content-studio": patch
---

Pin the agent CLI kernel at fe1dd3a, whose state refusal messages cite the closure design instead of naming a person; the executable bundle is rebuilt. Without `--json`, a refusal now prints a `Repair:` line with its repair action after the message line on stderr.

Other refusals from the kernel change wording: an option given before any command is named in the refusal; an option that needs a value refuses when the next word is another option, for example `--source --json`; and discovery triggers read as plain sentences.
