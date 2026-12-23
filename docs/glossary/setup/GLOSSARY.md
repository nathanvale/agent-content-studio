# Setup glossary

This glossary owns Setup and Doctor words for this repository.
See [the glossary map](../../../GLOSSARY-MAP.md) for the rest of the repository's words.

## Language

### Setup and Doctor words

**Doctor**:
The command that reports whether this machine can make Artifacts and hold them
in the Keep Port: it runs every Setup check and writes none of its own state.
Each Setup check returns pass, warn, fail, not set up (an Extra nobody has
asked for) or unknown (it could not tell, or a Setup check it needs is neither
pass nor warn). See also Setup, Extra and Doctor (repository).
_Avoid_: checkup, self-test (for doctor)

**Extra**:
An optional capability that Setup sets up only once a person asks for it, such
as Publish with its Credentials. Doctor shows an Extra nobody has asked for as
not set up, never as failed. See also Setup and Doctor.
_Avoid_: optional feature (for an extra)

**Fix**:
What Setup runs for one Setup check's setup repair, named after its main
program, such as `mise install`, `nlm login` or `gog drive mkdir`. Its Port's
Adapter supplies it. Setup runs one Fix at a time, only when its Setup check
fails with a setup repair, never for unknown, and runs the Setup checks again
after it. A Fix that signs in needs the person and is stopped after 10 minutes.
Setup plan lists the Fixes, and which need the person, without running them. See
also Setup, Setup check and Sign-in.
_Avoid_: remedy, auto-repair (for a fix)

**Google client**:
The OAuth client from Google Cloud that gog needs before it can start Google's
Sign-in for the Keep Port. Its file comes from the person; Setup hands it to gog
and keeps no copy. It names the app, not the person, and the Credentials Port
never holds it, so it is not a Credential. See also Keep, Sign-in and Setup.
_Avoid_: OAuth credentials (for a google client)

**Question**:
One value Setup asks for when neither a flag nor the user Setting holds it: the
Setting it fills, the text shown, the allowed values and a check of the answer.
A Question is never for a secret. Setup asks it only on a terminal and never
with `--no-input`; otherwise it lists every unanswered Question, with its flag,
in one stop. A file a Fix hands on, such as the Google client, comes only by its
flag and fills no Setting. See also Setup and Setting.
_Avoid_: prompt field (for a question)

**Setup**:
The command that brings this machine to where it can make Artifacts and hold
them in the Keep Port: it runs every Setup check in order and fixes only those
that fail, leaving a warn alone, and asks the person only for a Sign-in, a
user Setting it cannot find or the Google client file. With `--no-input` it
starts no Sign-in and lists the step. It records no "done" state: the Setup checks
are the state, so running it again does only what is missing. Each Adapter
supplies its own Setup checks for its Port. See also Doctor, Extra, Sign-in,
Port and Adapter.
_Avoid_: wizard, onboarding script (for setup)

**Setup check**:
One read-only, cheap check of this machine that Doctor reports and Setup
fixes. Its ID never changes and starts with its Port, or with tools or packages
for this repository's own checks. It returns pass, warn, fail, not set up or
unknown, and every result but pass carries one repair that says who acts:
Setup, the person, nobody until something else passes (wait), or no one
(none). A Setup check whose requirement is neither pass nor warn reports
unknown, waiting on that requirement. Each Adapter supplies the Setup checks
for its Port. One named exception to read-only: studio.signed-in runs nlm's
session check, which rewrites nlm's own saved sign-in cache; nothing changes
in NotebookLM. See also Doctor, Setup and Port.
_Avoid_: health check, probe (for a setup check)

## Words that need a qualifier

**Doctor (repository)**:
The agent-cli-kernel's development doctor, which checks that a checkout can run
its gates. Not Doctor, which checks this machine; write "repository doctor" for
this sense. See also Doctor.
