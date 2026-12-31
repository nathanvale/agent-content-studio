---
"agent-content-studio": patch
---

A private Pack or Archetype file that uses the same name twice in one place is now refused by name. Before, only the last entry was used, and nothing said that the first was ignored. Your file is not changed: rename or join the two entries, then run `archetype list` to check.
