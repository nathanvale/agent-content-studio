# Repository glossary

This file owns this repository's domain words.
Follow [the glossary map](GLOSSARY-MAP.md) for context glossaries.
While designing, run `domain-modeling`: it finds the terms and records them here.

## Language

Add terms as `**Term**:` followed by their meaning.
Use `_Avoid_:` for words a name and agent-doc prose must refuse.

### Domain words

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
