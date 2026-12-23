---
agent-content-studio: patch
---

`artifact make`, `artifact promote` and `episode publish` now keep the real reason a change failed, and all three and `setup` keep the real reason the state folder refused one. A lock another command holds for a moment refuses with `DOMAIN_CHANGE_HELD` and says to wait and run the command again, instead of blaming the state folder. A state folder that cannot take a change shows the reason, detail and repair the kernel gave, and a change that never finished shows which programs could not start. When a command cannot write its own record of a change, the message of `artifact make`, `artifact promote` and `episode publish` says so.

An error from a Studio, Keep or catalogue step now appears in the message, with account addresses and the query of each URL removed. When nothing has changed yet, which includes the Sign-in, Keep and Studio checks before a change, `artifact make` and `artifact promote` refuse with the new cause `DOMAIN_STEP_FAILED`. An error from the Publish or Credentials Port still shows no text, because it can hold a Credential. When `setup` cannot write the user Settings file, the message says why.

When the start of a Studio Job is not confirmed, the message no longer promises that running the command again finds it: it says a Job may already exist and to look in the Studio first. When the Studio lists a Job that user state does not record and the Run already has a Preview, `artifact make` points to `artifact promote` instead of a new Run.
