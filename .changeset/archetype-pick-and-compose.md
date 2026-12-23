---
"agent-content-studio": minor
---

Add `archetype list`, optional `--archetype` on `meme make plan` and `meme make`, built-in `beach-ink` and `beach-paper` Archetypes with `ink-style@1`, `paper-style@1` and `beach-day@1` Packs and PNG reference images, finished prompt composition, reference image saving and keeping, and backward-compatible `ResolvedSettings` and meme Provenance.

Tests removed: tests/plans-and-refusals.test.ts 1: only Packs an Archetype names are read now, so a duplicated Pack nobody names is no longer refused.
