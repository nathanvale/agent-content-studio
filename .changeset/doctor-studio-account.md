---
agent-content-studio: minor
---

Doctor's `studio.signed-in` check now compares the account of nlm's saved sign-in with a user Setting. Add the user Setting `studio-account`, one email address, beside `keep-account` in `settings.json`: until it is set, the check fails with a setup repair and nlm is not started. When NotebookLM accepts nlm's saved sign-in, the check compares the account nlm prints with the Setting, ignoring case. The same account passes, a different account fails with a person repair, and no readable account gives unknown. No cause or repair prints either address. The account is the one nlm saved when it signed in. Setup has no prompt for this Setting yet, so it lists the check as nothing it can run yet.
