---
agent-content-studio: minor
---

Add `agent-content-studio setup` and `agent-content-studio setup plan`. Setup runs Doctor's Setup checks, runs the Fix of each check that fails with a setup repair (`mise install` for `tools.pinned`, `bun install --frozen-lockfile` for `packages.locked`) through the program runner, and checks again. It never runs a person repair and never fixes an unknown; it stops once, listing every person repair. A value a check needs comes from its flag, then the user Setting, then a prompt; when Setup cannot prompt, it stops once listing every missing value with its question, allowed values and flag, and writes nothing. The prompt exists only when a caller injects one: `src/cli.ts` injects none, so the shipped command currently never prompts. Setup plan lists the Fixes and Questions without changing anything. Setup records no "done" state: a second run on a ready machine changes nothing.
