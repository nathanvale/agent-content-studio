---
"agent-content-studio": minor
---

Draw an infographic with OpenAI from an Outline: pass `--studio openai` and `--outline` to `infographic make plan`. The Plan shows the exact words and layout that would be sent, the fixed drawing instructions, the note's own words behind each takeaway, the cost and what is left of the month's cap. `infographic make` then needs the code from that Plan and sends one request. The note, its name and its line numbers are never sent. OpenAI is used only when `--studio openai` is given, and it needs the `picture-program` Setting. Build and install the picture program again first: one from before this release refuses an infographic and sends nothing.
