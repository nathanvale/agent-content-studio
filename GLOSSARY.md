# Repository glossary

This file owns this repository's domain words.
Follow [the glossary map](GLOSSARY-MAP.md) for context glossaries.
While designing, run `domain-modeling`: it finds the terms and records them here.

## Language

Add terms as `**Term**:` followed by their meaning.
Use `_Avoid_:` for words a name and agent-doc prose must refuse.

### Domain words

**Account**:
One signed-in identity at a Studio service, such as one Google account in
NotebookLM, with its own sign-in and its own notebooks. Accounts are named in
user config and can be switched per run, so one run can generate in one Account
and a later run publish from another. NotebookLM's own `--profile` flag is an
Account in this language.
_Avoid_: profile, login, user (for an account)

**Plan**:
What a run would do, shown without doing it: the resolved settings with their
provenance, the Studio commands and the quota they would spend.
_Avoid_: dry run, simulation (for a plan)

**Preview**:
An artifact made under a draft Profile to check a show cheaply. A Preview never
reaches a Feed.
_Avoid_: draft artifact, test episode (for a preview)

**Profile**:
A named set of setting overrides that a run activates explicitly, such as
`--profile draft`. Profiles sit in the run layer, so they override packs instead
of conflicting with them, and they may inherit from another Profile.
_Avoid_: preset, mode, template (for a profile)

**Promote**:
Regenerate a Preview as a final artifact from the Preview's recorded resolved
settings, without its draft Profile.
_Avoid_: publish, finalise (for promote)

**Keyed list**:
A list setting whose items each carry a Merge key, so a later layer or an
Overlay can replace or remove one item without restating the rest. Item order
comes from layer, Overlay depth and key, never from the order packs were loaded.
_Avoid_: array, ordered list (for a keyed list)

**Merge key**:
The key that marks two items of a Keyed list as the same item across packs and
layers, such as `teaser` on a focus line. Merge keys are shared vocabulary, not
free text.
_Avoid_: id, slug (for a merge key)

**Remove marker**:
A Keyed list item that removes the item with the same Merge key from the layers
below it. A Remove marker for a key nothing defines is refused, and the removal
stays in the resolved settings with its provenance.
_Avoid_: delete, tombstone, null (for a remove marker)

## Words that need a qualifier

<!-- BEGIN:agent-repo-template-glossary -->

## Template words

Bootstrap wrote these words, and the Template upgrade rewrites them; a check refuses a hand edit inside this Marked block. Write this repository's own words above it.

**ADR**:
A decision record: one hard-to-reverse design decision and its trade-offs.

**Repository hook**:
This repository's own pre-commit step: an executable file the repository owns
and the template never writes, at the path the first comment in
`.githooks/pre-commit` names. The template's commit hook runs it first; a
non-zero exit stops the commit, and after a zero exit the template's checks
still run.

<!-- END:agent-repo-template-glossary -->
