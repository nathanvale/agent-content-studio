---
"agent-content-studio": patch
---

A private Pack or Archetype file that has two entries with one name in the same place is now refused by name. Before, only the last entry was used, and nothing said that the first was ignored. Your file is not changed. To keep what was used until now, put the last entry's value where the first entry is, and remove the other, then run `archetype list` to check. Mend it that way if a meme made with the file is not finished: any other change to the file means that meme needs a new Plan and yes.
