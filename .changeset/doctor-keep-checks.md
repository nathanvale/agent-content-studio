---
agent-content-studio: minor
---

Doctor reports Keep's readiness through three Setup checks the drive Keep Adapter supplies: `keep.client.present` (warns with a deadline while a Testing client could end the sign-in), `keep.account.signed-in` and `keep.folder.ready` (read-only, through the folder's capabilities). Each network check has its own 10-second time limit, the whole run is capped at 20 seconds, and a timeout, being offline or a Drive 403 or 429 gives unknown with a wait repair (exit 75).
