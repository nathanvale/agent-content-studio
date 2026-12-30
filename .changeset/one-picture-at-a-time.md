---
"agent-content-studio": minor
---

Coordinate the picture program and its Adapter with `command.lock`, `program.lock`, and `drawing.json` so that, with the lock files left alone, one Run sends at most one request and one picture is drawn at a time on one Mac. Add `"unknown"` to `ImageCause.sent` and warn on `meme make plan --try-again` when an earlier try is in doubt or still drawing. The picture program remains unwired in the released command.
