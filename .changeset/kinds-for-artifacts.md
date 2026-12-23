---
agent-content-studio: patch
---

Every Artifact record now names its Artifact kind, and `audio-overview` is the only one. Commands print the same output as before. A record written before this change reads as `audio-overview`; a record of a kind this release does not know is reported unreadable instead of being treated as audio.
