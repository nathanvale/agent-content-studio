# Repository glossary

This file owns this repository's domain words.
Follow [the glossary map](GLOSSARY-MAP.md) for context glossaries.
While designing, run `domain-modeling`: it finds the terms and records them here.

## Language

Add terms as `**Term**:` followed by their meaning.
Use `_Avoid_:` for words a name and agent-doc prose must refuse.

### Domain words

**Account**:
One signed-in identity at a Studio, such as one Google account in NotebookLM,
with its own Notebooks. It is proved through Sign-in. Accounts are named in user
config and can be switched per Run. The Keep Port signs in to the Google account
its keep-account Setting names, which is not a Studio's Account. The Publish
Port authenticates with Credentials. See also Sign-in, Credential and Profile
(NotebookLM).
_Avoid_: a login (the identity, for an account), user (for an account)

**Adapter**:
One implementation behind a Port, such as the NotebookLM Adapter behind the
Studio Port. Every Port has a scripted fake Adapter for tests and one shared
contract test that every Adapter of that Port passes. See also Port.
_Avoid_: driver, connector (for an adapter)

**Archetype**:
A named composition of Packs, each named by Pack reference, such as a commute
digest made of a voice, a format and a content Pack. A Run names one or more
Archetypes, and they compose only by adding: all their Packs act together, in
any order, naming one twice is the same as naming it once, and two Packs that
disagree on a value are refused, never settled by order. No Archetype overrides
or removes another's part; a Profile is the place to override on purpose. Every
Artifact records the Archetypes it was made from, in the order named, and the
Keep folder groups its Keep copy by the first. A Series is made from the same
Archetypes throughout, and a Plain Archetype is a kind of Archetype. Other tools
use archetype for a kind of record or note; here an Archetype always makes
Artifacts. See also Pack, Profile, Series, Plain Archetype, Keep folder and Keep
copy.
_Avoid_: recipe, bundle, preset (a named composition, for an archetype); base
archetype, child archetype (Archetypes never build on one another)

**Artifact**:
One file a Studio generates for a request, of one Artifact kind. Every Artifact
is at one stage: preview or final. A Preview is an Artifact at the preview
stage, and Promote moves a Preview to final. A final Artifact never changes.
Publishing a final audio Artifact makes an Episode, which points at the
Artifact; being published is a stage of the Episode, not of the Artifact. An
Artifact's Provenance records what made it, and the Keep Port holds every final
Artifact. See also Artifact kind, Episode, Provenance and Keep.
_Avoid_: asset, output, deliverable, master (for an artifact)

**Artifact kind**:
What sort of file an Artifact is: an audio overview, an infographic, a comic, a
meme image, a video, a slide deck, a report, flashcards, a quiz, a mind map, a
data table or a site. Each Artifact is of one Artifact kind. An Archetype says
how an Artifact was composed; its Artifact kind says what it is. See also
Artifact, Archetype, Plain Archetype and Keep copy.
_Avoid_: media type, file type (for an artifact kind)

**Concept**:
One written idea for a meme, before any picture is made: its captions, what the
picture shows and why it is funny. The person's agent writes Concepts and the
person picks one. See also Lens.
_Avoid_: draft, prompt (for a concept)

**Content Studio**:
This tool as a whole, run as `agent-content-studio`. A bare Studio always means
a service behind the Studio Port, such as NotebookLM, never this tool. See also
Studio.
_Avoid_: the Studio (for this tool)

**Credential**:
A stored secret that the Credentials Port uses to run an approved program for
an Adapter, such as a Publish origin token or an image model key. The Port
never returns the secret. Separate from Sign-in, which proves an Account; one
password-manager Adapter may serve both Ports. See also Sign-in and Account.
_Avoid_: auth token, token store (for a credential)

**Doctor**:
The command that reports whether this machine can make Artifacts and hold them
in the Keep Port: it runs every Setup check and writes none of its own state.
Each Setup check returns pass, warn, fail, not set up (an Extra nobody has
asked for) or unknown (it could not tell, or a Setup check it needs is neither
pass nor warn). See also Setup, Extra and Doctor (repository).
_Avoid_: checkup, self-test (for doctor)

**Episode**:
One place in one Feed for a final audio Artifact, with an identity that never
changes; at any time it points at one final Artifact. Publish makes it at the
published stage; Withdraw moves it to the withdrawn stage; Replace gives it a
new final Artifact and retains its identity, so podcast apps show it as the
same Episode. Publishing one Artifact to two Feeds makes two Episodes. An
Episode is part of a Series and is numbered within it. An Artifact that is never
published has no Episode. See also Artifact, Feed, Publish, Replace and
Withdraw.
_Avoid_: track, recording (for an episode)

**Extra**:
An optional capability that Setup sets up only once a person asks for it, such
as Publish with its Credentials. Doctor shows an Extra nobody has asked for as
not set up, never as failed. See also Setup and Doctor.
_Avoid_: optional feature (for an extra)

**Feed**:
The podcast that Episodes are published to for listening, such as one private
podcast. Series and Episodes are part of a Feed. Each Feed is separate: a test
Feed, for trying a change apart from the real one, holds its own Episodes;
"test Feed" names a Feed, while automated checks are tests. The
Publish Port puts the Feed on the origin; the Feed itself is not a Port. See
also Episode, Series and Publish.
_Avoid_: channel, show (for a feed)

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

**Job**:
One generation that a Studio queues, from queued to running to completed or
failed. A Job can outlive the Run that started it: after a crash, the Job
resumes from its recorded ID instead of being created again. Only Studios that
queue work have Jobs.
_Avoid_: task, operation (for a job)

**Keep**:
The Port that holds a private copy of every final Artifact, together with its
Provenance and a copy of the inputs it records (its Sources, or its prompt and
reference images), so Remake still works after a Source changes. The Keep Port
holds no Previews, and holds each final Artifact once, however many Episodes
point at it. It never drops a copy when an Episode is withdrawn or its Artifact
is replaced; it drops one only at the owner's request, to delete one of its
Sources or to delete an image Artifact. Each final Artifact becomes one Keep
copy in the Keep folder. Write "Keep Port" in prose, because keep is also an
ordinary verb. See also Artifact, Keep copy, Keep folder, Provenance, Publish,
Replace and Withdraw.
_Avoid_: storage (for keep: the private copy), archive (for keep)

**Keep copy**:
One final Artifact as the Keep Port holds it: the Artifact, its Provenance and a
copy of its inputs, sealed with a fingerprint so any change shows. A Keep copy
is found by its fingerprint, never by the folder it sits in, so moving or
renaming folders loses nothing. A Keep copy is part of a Keep folder. See also
Keep, Keep folder, Archetype and Artifact kind.
_Avoid_: backup, snapshot (for a keep copy)

**Keep folder**:
The one Google Drive folder, named by the keep-folder Setting, that holds every
Keep copy for the Google account the keep-account Setting names, grouped by the
first Archetype each Artifact names. Setup makes it; the person may move or
rename it, because the Keep Port finds it by the ID that Setting holds. Keep
copies are part of a Keep folder. See also Keep, Keep copy, Archetype and Setup.
_Avoid_: vault (for the keep folder)

**Keyed list**:
A list Setting whose items each carry a Merge key, so a higher Layer or an
Overlay can override one item, or remove it with a Remove marker, without
restating the rest. Item order comes from Layer, Overlay depth and key, never
from the order Packs were loaded. A Keyed list is a kind of Setting.
_Avoid_: array, ordered list (for a keyed list)

**Layer**:
One rank of Setting resolution. From lowest to highest: Declared default, user,
Pack and Run. The Declared default Layer holds each Setting declaration's
default. A higher Layer overrides a lower one; within one Layer, two Packs that
disagree on a single value conflict, except an Overlay over its base.
_Avoid_: scope, level, tier (for a layer)

**Lens**:
A kind of Pack that teaches one way of being funny: a book, its author, one
grounding line and written rules, such as dry wit or puns. A Lens is either a
delivery (how the joke is said) or a trick (the wordplay), and a meme has one
delivery and at most one trick. See also Concept.
_Avoid_: tone, persona, studio archetype (for a lens)

**Merge key**:
The name that marks two items of a Keyed list as the same item across Packs and
Layers. Its Setting declaration says whether the names come from a fixed list,
such as `teaser`, or are open for a Pack to choose, such as the prop
`beach-umbrella`. It counts only within its own Keyed list, and two Packs that
use one for different things conflict, except an Overlay over its base.
_Avoid_: id, slug (for a merge key)

**Notebook**:
A collection of Sources in one Account that the NotebookLM Studio generates
Artifacts from. A Notebook is known only within its Account; image Studios have
no Notebook.
_Avoid_: project, workspace (for a notebook)

**Overlay**:
A kind of Pack built on one base Pack: it inherits the base's Settings and may
override or remove them, and it wins over its base without a conflict. See also
Pack.
_Avoid_: child pack, extension (for an overlay)

**Pack**:
Plain-data Setting values with a name and a version, released on its own or kept
private. A Pack never chooses an Account. A Pack version never changes once it
is released or a final Artifact has used it; a change makes a new version. An
Overlay and a Lens are each a kind of Pack, and Packs are part of an Archetype.
See also Pack reference and Archetype.
_Avoid_: plugin, theme, preset (a set of values, for a pack), package (for a
pack; package means an npm package)

**Pack reference**:
A Pack named with its version, written `name@version`. An Artifact's Provenance
records the Pack references it was made with, each with a fingerprint that shows
any edit. See also Pack and Provenance.
_Avoid_: pack ID, pack name (for a pack reference)

**Plain Archetype**:
A built-in Archetype for one Artifact kind that composes only Content Studio's
own Pack for that kind, such as `audio-overview`. A Run that names no Archetype
uses the Plain Archetype for the Artifact kind it asks for, so a Run made once,
with no Archetype of its own, still has a real Archetype. A Plain Archetype is a
kind of Archetype. See also Archetype and Artifact kind.
_Avoid_: default archetype, catch-all, miscellaneous (for a plain archetype)

**Plan**:
What a Run would do, shown without doing it: the resolved Settings with their
source Layer, the Studio commands and the quota they would spend.
_Avoid_: dry run, simulation (for a plan)

**Port**:
One purposeful conversation between this tool and an outside system, named by
what it is for. The Ports are Studio, Sign-in, Credentials, Publish and Keep;
the Feed is not a Port. Each Port has one or more Adapters. See also Adapter.
_Avoid_: integration, interface (for a port)

**Preview**:
An Artifact at the preview stage: one made under a Profile marked draft to check
it cheaply, or any picture an image Studio makes, until the person approves it.
A Preview never reaches a Feed; Promote moves it to final.
_Avoid_: draft artifact (for a preview); test episode (write "Episode in a test
Feed")

**Profile**:
A named set of Setting overrides that a Run activates explicitly, such as
`--profile quick`. Profiles sit in the Run Layer, so they override Packs instead
of conflicting with them, and they may inherit from another Profile. A Profile
marked draft makes Previews. See also Profile (NotebookLM).
_Avoid_: preset (a run override, for a profile), mode, template (for a profile)

**Promote**:
Move a Preview to the final stage. An image Preview becomes final exactly as it
is, even one made under a draft Profile, because a new one would differ. Any
other Preview is generated again from its Provenance, with the Layers resolved
again without the draft Profile, so every value that Profile overrode returns.
See also Preview and Remake.
_Avoid_: publish (for promoting a preview), finalise (for promote)

**Provenance**:
The record of what made an Artifact: its Sources, or for an image Studio its
prompt and reference images with their Reference roles; its Archetypes; its Pack
references; its Run Settings; and its Studio. Remake generates again from it,
and so does Promote, except for an image. A remake is close, not exact: a Studio
can change after the Artifact was made. Remake uses the Keep Port's copy of the
Artifact's inputs. See also Artifact, Keep, Pack reference and Remake.
_Avoid_: lockfile, metadata (for provenance)

**Publish**:
The Port that puts Episodes and the Feed on an origin that podcast apps stream
from. Publishing a final audio Artifact to a named Feed makes an Episode at the
published stage. Publish names both the Port and its action. See also Feed,
Keep, Replace and Withdraw.
_Avoid_: storage (for publish: the streaming origin), host, upload (for publish)

**Question**:
One value Setup asks for when neither a flag nor the user Setting holds it: the
Setting it fills, the text shown, the allowed values and a check of the answer.
A Question is never for a secret. Setup asks it only on a terminal and never
with `--no-input`; otherwise it lists every unanswered Question, with its flag,
in one stop. A file a Fix hands on, such as the Google client, comes only by its
flag and fills no Setting. See also Setup and Setting.
_Avoid_: prompt field (for a question)

**Reaction**:
How a meme went down with one person, typed in, never guessed: loved it, liked
it or fell flat. The sender's and the recipient's are kept apart, and no
Reaction means not known. It never joins a Keep copy.
_Avoid_: rating, score (for a reaction)

**Reference role**:
The part an image passed to an image Studio plays: style, layout, frame,
typography, character, wardrobe, prop, place or expression. Write "style
reference" for the role and "style Pack" for a Pack. See also Studio.
_Avoid_: image type, tag, outfit (for a reference role)

**Remake**:
Generate a final Artifact again from everything its Provenance records, as a new
final Artifact, or for an image a new Preview. Replace can put a remade audio
Artifact into an existing Episode. See also Promote, Provenance and Replace.
_Avoid_: regenerate, rerun (for remake)

**Remove marker**:
A Keyed list item that removes the item with the same Merge key from the Layers
below it. A Remove marker for a key nothing defines is refused, and the removal
stays in the resolved Settings with its source Layer.
_Avoid_: delete, tombstone, null (for a remove marker)

**Replace**:
Give an Episode a new final audio Artifact, such as one made by Remake,
retaining the Episode's identity so podcast apps show the same Episode with new
audio. The earlier Artifact stays in the Keep Port. See also Episode, Publish,
Remake and Withdraw.
_Avoid_: republish, update, re-upload (for replace)

**Run**:
One invocation of the command-line tool. Its flags and its Profile form the Run
Layer.
_Avoid_: session, execution (for a run)

**Series**:
A named, ordered set of Episodes in one Feed, whose Artifacts are all made from
the same Archetypes. A Series is part of a Feed, and Episodes are numbered
within their Series. See also Feed, Episode and Archetype.
_Avoid_: season, playlist (for a series)

**Setting**:
One named, typed value that shapes an Artifact, such as its language or its
length, resolved through the Layers. A Keyed list is a kind of Setting.
_Avoid_: option, config value, parameter (for a setting)

**Setting declaration**:
The one definition of a Setting: its type, its default and its merge rule. Its
default sits in the Declared default Layer. See also Merge key.
_Avoid_: schema entry, option declaration (for a setting declaration)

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

**Sign-in**:
Proving an Account to its Studio, or checking that it is still proved, once per
Account through the Sign-in Port. Each sign-in method is an Adapter behind that
Port: NotebookLM's browser sign-in first, others such as a cloud directory or a
password manager later. Only user config and the Run choose which Account signs
in; a Pack never does. The word also covers Google's own sign-in for the Keep
Port: it proves the Google account the keep-account Setting names, which is not
an Account, and gog holds it, not the Sign-in Port. See also Account, Credential
and Google client.
_Avoid_: auth, authentication, login (the act, for sign-in)

**Source**:
One item added to a Notebook for the NotebookLM Studio, such as a spec, notes or
a web page, known by its ID within that Notebook.
_Avoid_: document, file, input (for a source)

**Studio**:
A service that makes Artifacts from a request, behind the Studio Port:
NotebookLM from a Notebook's Sources, image Studios from a prompt and reference
images. Each Studio declares what it can do, such as which Reference roles or a
transparent background it supports, and refuses a Setting it cannot honour as
unsupported. Not Content Studio, which is this tool. See also Content Studio and
Reference role.
_Avoid_: provider, backend, engine (for a studio)

**Withdraw**:
Remove a published Episode from its Feed, moving the Episode to the withdrawn
stage. The Keep Port still holds its Artifact; nothing is lost. See also
Episode, Publish and Replace.
_Avoid_: unpublish, take down (for withdraw)

## Words that need a qualifier

**Doctor (repository)**:
The agent-cli-kernel's development doctor, which checks that a checkout can run
its gates. Not Doctor, which checks this machine; write "repository doctor" for
this sense. See also Doctor.

**Profile (NotebookLM)**:
NotebookLM's `--profile` flag names an Account, not a Profile. Write
"NotebookLM profile" for that flag; a bare Profile always means this tool's
Run overrides. See also Account and Profile.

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
