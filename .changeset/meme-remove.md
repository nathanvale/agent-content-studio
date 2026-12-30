---
"agent-content-studio": minor
---

Add `meme remove plan` and `meme remove` commands to remove a meme or a single try across Drive's bin, private Reactions, the image Studio, and user state while shrinking Run records to retain spending and stop accounting.

`meme make --run <run> --give-up` and `artifact promote <artifact> --give-up` end an earlier try of the same command that never finished, so the meme can be removed. They ask for no picture, spend nothing, upload nothing and delete nothing, and a cost that may have been paid still counts against the monthly cap. When an unfinished change stops `meme remove`, the message prints the exact command.

`meme make` that waits for a handed-in picture is now a finished change: `state report` no longer lists it, and `meme remove` works straight away. `meme make` without `--concept` or `--yes` now refuses with `DOMAIN_CONCEPT_UNREADABLE` or `DOMAIN_YES_MISMATCH` instead of `USAGE_INVALID_INVOCATION`.
