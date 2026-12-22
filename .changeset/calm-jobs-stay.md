---
agent-content-studio: patch
---

`artifact make` and `artifact promote` no longer create a second Studio Job when the Studio does not list the one user state records. They refuse with the new cause `DOMAIN_JOB_NOT_LISTED`, keep the recorded Job key, and ask for the same command again before a new Run, because a Studio can list a Job late. While waiting, a Job whose key differs from the recorded one, or a recorded Job the Studio stops listing, stops the change with `DOMAIN_CHANGE_PARTIAL` instead of being accepted or reported as failed. When the Run already has a Preview, `artifact make` points to `artifact promote` instead of a new Run, and a partial make, promote or publish says to do what its message names before running the command again. A record with no Job key still starts its Job as before.
