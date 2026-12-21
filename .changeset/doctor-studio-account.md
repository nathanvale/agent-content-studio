---
agent-content-studio: minor
---

Doctor's `studio.signed-in` check now compares the account of nlm's saved sign-in with a user Setting. Add the user Setting `studio-account`, one email address, beside `keep-account` in `settings.json`: until it is set, the check fails with a setup repair and nlm is not started. When NotebookLM accepts nlm's saved sign-in, the check compares the account nlm prints with the Setting, ignoring case. The same account passes, a different account fails with a person repair, and no readable account gives unknown. No cause or repair prints either address. The check trusts the account label nlm saved with the sign-in; it does not ask Google whose session it is. A manual cookie import (`nlm login --manual`) keeps the label the profile already had, so after importing another account's cookies the check can pass for the wrong account. Setup has no prompt for this Setting yet, so it lists the check as nothing it can run yet.

The check also reports a session Google rejects as an expired sign-in, with a person repair. When nlm has no saved page token, it words that rejection as "Could not verify NotebookLM credentials", and Doctor took it for being offline (unknown, with a wait repair).

A user Settings file or a catalogue record that is not JSON is now reported without the JSON parser's message, which could quote a word from the file, such as part of an email address.
