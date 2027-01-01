---
"agent-content-studio": minor
---

Infographics can now be made with NotebookLM, which is the default infographic Studio. `infographic make plan` says what NotebookLM gets and which copies stay there, and `infographic make` needs the code from that Plan. It sends the whole note once into a Notebook named after the Run, saves the picture as a Preview, and finds the picture again if its answer was lost. The Notebook, with the note and the picture, stays in NotebookLM until you delete it. A sign-in that expired, a note that is too long, or an nlm other than 0.20.3 is refused before the note is sent. Sign-in checks, Doctor and setup now ignore `NOTEBOOKLM_COOKIES`, so the account that is checked is the one that gets the note.
