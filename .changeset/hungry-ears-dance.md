---
agent-content-studio: minor
---

Added the first Artifact path: `artifact make --source <file>`, `artifact promote <id>`, `episode publish <id> --feed <name>` and `state report`, with a look-only Plan for each changing command (`artifact make plan`, `artifact promote plan`, `episode publish plan`) that prints every resolved Setting with the Layer it came from. Settings come from the built-in `audio-overview@1` Pack and the draft Profile. Changes are recorded in a journal under `XDG_STATE_HOME`, so a crashed or timed-out make resumes its Studio Job instead of starting a second one. This release ships no Adapters yet: each changing command refuses with `DOMAIN_ADAPTER_MISSING` and names the module that will supply it, while Plans and `state report` work.
