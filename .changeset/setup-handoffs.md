---
agent-content-studio: minor
---

Setup now takes a new Mac from nothing to ready to keep, one Fix at a time, checking again after each. `setup plan` lists every step it would take now and later, and which ones need the person, without starting any.

- `--studio-account` and `--keep-account` fill the two account Settings; each is checked before it is written.
- `--google-client <file>` hands a Desktop app OAuth client file to gog on standard input. A missing or malformed file, or a Web application client, is refused before gog runs. Setup keeps no copy, stores no path, prints no content and never replaces a client gog already has.
- Setup starts NotebookLM's own sign-in (`nlm login`), then Google's (`gog auth add` for the keep-account, limited to Drive files this tool makes), and checks which account signed in. Each is stopped after 10 minutes. nlm ends its own wait after 5 minutes and has no setting for it, so Setup starts it once more in the time left. A sign-in saved for another account is left to the person, with a separate nlm profile as the way that keeps it. Setup renews a gog sign-in only when none is saved for that account and client, or its scopes show only the files this tool makes; a wider sign-in, or one with no recorded scopes, is left to the person, because signing in again would narrow it. With `GOG_CLIENT` set, Setup starts no gog sign-in, because gog would save that client for the account everywhere. On a wrong account, nlm itself saves whichever account signs in on the second browser it opens, and Setup says so.
- Over SSH, or on Linux with no display, Setup starts gog's remote sign-in and prints the Google address for the person to open; the NotebookLM sign-in is listed as a step for the person.
- `--no-input` starts no sign-in and lists the steps.
- Setup finds nlm and gog again in each round, through `mise which` when PATH has neither, so the tools its own `mise install` adds are found in the same run. `GOG_ACCESS_TOKEN`, `GOG_AUTH_MODE` and `GOG_GOOGLE_API_BASE_URL` never reach a gog call, so checks, Fixes and `artifact promote` act as the saved sign-in.
- With `keep-folder` unset, Setup makes the Drive folder "Agent Content Studio Keep" and saves its ID. It looks again once it holds the Setup lock, and first looks for one it made before. When Drive did not confirm a folder it asked for and lists none, Setup stops for the person rather than make a second one. A `keep-folder` that is set is never replaced, even when its check fails.

Doctor now judges the gog sign-in that Drive calls really use when one address is signed in under several Google clients, and a gog sign-in without Drive access fails its check. A gog answer that is not JSON is reported without the parser's message, which could quote it. An answer that lacks a field gog always writes, or that was cut short, is unknown, and no account address a program prints reaches Doctor, Setup or `artifact promote`.
