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
user config and can be switched per Run, so one Run can generate in one Account
and a later Run download from another. NotebookLM's own `--profile` flag is an
Account in this language.
_Avoid_: login, user (for an account)

**Archetype**:
A named composition of Packs, such as a commute digest made of a voice, a format
and a content Pack.
_Avoid_: recipe, bundle, preset (for an archetype)

**Artifact**:
One file a Studio generates from a Notebook's Sources: an audio overview, an
infographic, a comic, a video, a slide deck, a report, flashcards, a quiz, a
mind map, a data table or a site.
_Avoid_: asset, output, deliverable (for an artifact)

**Credential**:
A stored secret handed to an adapter on each call, such as a storage token or
an image model key, through the Credentials port. Separate from Sign-in, which
proves who you are once; one password-manager adapter may serve both ports.
_Avoid_: auth, token store (for a credential)

**Episode**:
An audio Artifact published to a Feed, with its title, its number and the
resolved settings it was made from. An Artifact that is never published is not
an Episode.
_Avoid_: track, recording (for an episode)

**Feed**:
The podcast feed that Episodes are published to for listening, such as one
private feed.
_Avoid_: channel, show (for a feed)

**Job**:
One Artifact generation inside a Run, from queued to completed or failed.
_Avoid_: task, operation (for a job)

**Keyed list**:
A list Setting whose items each carry a Merge key, so a later Layer or an
Overlay can replace or remove one item without restating the rest. Item order
comes from Layer, Overlay depth and key, never from the order Packs were loaded.
_Avoid_: array, ordered list (for a keyed list)

**Layer**:
One level of setting resolution. From lowest to highest: Studio default, user,
Pack and Run. A higher Layer overrides a lower one; within one Layer, two Packs
that disagree on a single value conflict.
_Avoid_: scope, level, tier (for a layer)

**Merge key**:
The key that marks two items of a Keyed list as the same item across Packs and
Layers, such as `teaser` on a focus line. Merge keys are shared vocabulary, not
free text.
_Avoid_: id, slug (for a merge key)

**Notebook**:
A collection of Sources in one Account that a Studio generates Artifacts from. A
Notebook is known only within its Account.
_Avoid_: project, workspace (for a notebook)

**Overlay**:
A Pack built on one base Pack: it inherits the base's settings and may replace
or remove them, and it wins over its base without a conflict.
_Avoid_: child pack, extension (for an overlay)

**Pack**:
Plain-data Setting values with a name and a version, released on its own. A
Pack never chooses an Account. A released Pack version never changes; a change
releases a new version.
_Avoid_: plugin, preset, theme (for a pack)

**Pack reference**:
A Pack named with its version, written `name@version`. Every Episode records
the Pack references it was made with, so a remake uses the same Packs, with the
Sources and settings the Episode also records. A remake is close, not exact: a
Studio or a web Source can change after the Episode was published.
_Avoid_: pack ID, pack name (for a pack reference)

**Plan**:
What a Run would do, shown without doing it: the resolved settings with their
provenance, the Studio commands and the quota they would spend.
_Avoid_: dry run, simulation (for a plan)

**Preview**:
An Artifact made under a draft Profile to check it cheaply. A Preview never
reaches a Feed.
_Avoid_: draft artifact, test episode (for a preview)

**Profile**:
A named set of Setting overrides that a Run activates explicitly, such as
`--profile draft`. Profiles sit in the Run Layer, so they override Packs instead
of conflicting with them, and they may inherit from another Profile.
_Avoid_: preset, mode, template (for a profile)

**Promote**:
Regenerate a Preview as a final Artifact. A Preview records its Sources, Pack
references and Run settings, not only the resolved result, so Promote resolves
the Layers again without the draft Profile and every value it overrode returns.
_Avoid_: publish, finalise (for promote)

**Remove marker**:
A Keyed list item that removes the item with the same Merge key from the Layers
below it. A Remove marker for a key nothing defines is refused, and the removal
stays in the resolved settings with its provenance.
_Avoid_: delete, tombstone, null (for a remove marker)

**Run**:
One invocation of the command-line tool. Its flags and its Profile form the Run
Layer.
_Avoid_: session, execution (for a run)

**Series**:
A named, ordered set of Episodes made from one Archetype.
_Avoid_: season, playlist (for a series)

**Setting**:
One named, typed value that shapes an Artifact, such as its language or its
length, resolved through the Layers.
_Avoid_: option, config value, parameter (for a setting)

**Setting declaration**:
The one definition of a Setting: its type, its default and its merge rule.
_Avoid_: schema entry, option declaration (for a setting declaration)

**Sign-in**:
Proving an Account to its Studio, once per Account, through the Sign-in port.
Each kind of identity is an adapter behind that port: NotebookLM's browser
sign-in first, others such as a cloud directory or a password manager later.
Only user config and the Run choose which Account signs in; a Pack never does.
_Avoid_: auth, login, authentication (for sign-in)

**Source**:
One item added to a Notebook, such as a spec, notes or a web page, known by
its ID within that Notebook.
_Avoid_: document, file, input (for a source)

**Studio**:
A service that makes Artifacts from Sources, behind the Studio port. Each
Studio declares what it can do, such as which reference roles or a transparent
background it supports, and refuses a Setting it cannot honour as unsupported.
_Avoid_: provider, backend, engine (for a studio)

## Words that need a qualifier

**Profile (NotebookLM)**:
NotebookLM's `--profile` flag names an Account, not a Profile. Write
"NotebookLM profile" for that flag; a bare Profile always means this tool's
Run overrides.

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
