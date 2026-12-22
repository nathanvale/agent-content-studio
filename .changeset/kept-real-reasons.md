---
agent-content-studio: patch
---

`artifact make`, `artifact promote`, `episode publish` and `setup` now keep the real reason a change failed. A lock another command holds for a moment refuses with `DOMAIN_CHANGE_HELD` and says to wait and run the command again, instead of blaming the state folder. A state folder that cannot take a change shows the reason, detail and repair the kernel gave. An error from a Studio, Keep or catalogue step during a change now appears in the message, with account addresses removed; when nothing has changed yet, `artifact make` and `artifact promote` refuse with the new cause `DOMAIN_STEP_FAILED`. An error from the Publish or Credentials Port still shows no text, because it can hold a Credential. When the Studio lists a Job that user state does not record and the Run already has a Preview, `artifact make` points to `artifact promote` instead of a new Run.
