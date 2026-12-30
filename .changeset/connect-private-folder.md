---
"agent-content-studio": minor
---

Connect the `private-folder` user Setting in `settings.json` to `meme reaction plan`, `meme reaction`, and `meme brief`.

The Setting takes an existing absolute folder path outside this repository checkout, validates it lazily when a command needs it, binds the folder into the `meme reaction` `--yes` fingerprint, and re-reads it inside the transaction. Plans created before this change need a fresh `meme reaction plan`.
