---
"agent-content-studio": minor
---

Add the `default-archetype` user Setting in `settings.json` (for example `"default-archetype": "beach-ink"`) so `meme make plan` uses that Archetype automatically when `--archetype` is left out, announces it in the Plan message and `defaultArchetype` data field, and writes `--archetype <name>` into `yesCommand`. Passing `--archetype` ignores the Setting, and `meme make` without `--archetype` still checks a plain request first so earlier Runs can finish before falling back to `default-archetype`.
