---
"agent-content-studio": minor
---

A meme Concept can now answer a meme someone sent by adding an optional `answers` field (`{ "with": "cover" | "topper", "original": "<file name>" }`). `meme make plan` and `meme make` read the picture in the Concept file's folder only to fingerprint it, include `with` and the fingerprint in the yes and in Provenance, require a `why` line on a topper, refuse handing in or matching the original picture, and never copy, send or keep the original picture.
