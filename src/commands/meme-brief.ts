import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { buildJokeBrief } from "../archetype/brief.ts";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { parseConcept } from "../concept/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { Lens, LensEntry } from "../lens/rules.ts";
import { briefOffLimitsOf } from "../off-limits/rules.ts";
import type { OffLimitsBriefState } from "../off-limits/rules.ts";
import { readReactions } from "../reaction/folder.ts";
import { reactionCountsFor } from "../reaction/rules.ts";
import type {
  BriefMemeFact,
  BriefReactions,
  ReactionIssue,
} from "../reaction/rules.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import { resolveArchetypeNames } from "./meme-archetype.ts";
import { briefArchetypeFlag } from "./meme-flags.ts";
import { briefArchetypeRefusedStation } from "./meme-stations.ts";
import { readStateOffLimits } from "./off-limits-settings.ts";
import { packStation, unchangedStation } from "./stations.ts";
import type { Wiring } from "./wiring.ts";

const identity = "agent-content-studio.meme-brief";

function offLimitsBriefNote(state: OffLimitsBriefState): string {
  switch (state.status) {
    case "set":
      return "An off-limits list is set.";
    case "not-set":
      return "No off-limits list is set.";
    case "not-readable":
      return `The off-limits list is not readable (${state.reason}); repair ${state.path}.`;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function reactionsBriefNote(state: BriefReactions): string {
  switch (state.status) {
    case "no-private-folder":
      return "No private folder is set in this release, so no Reactions were read.";
    case "folder-missing":
      return "The private folder is missing, so no Reactions were read.";
    case "not-readable":
      return `Reactions were not read because ${state.path} is not readable (${state.reason}).`;
    case "read": {
      if (state.unreadable.length > 0) {
        const noun = state.unreadable.length === 1 ? "file" : "files";
        return `Reactions were read; the counts leave out ${String(state.unreadable.length)} unreadable ${noun}.`;
      }
      if (
        state.recipient.status === "too-early" &&
        state.sender.status === "too-early"
      )
        return `Reactions were read (too early to tell: ${String(state.recipient.count)} recipient, ${String(state.sender.count)} sender).`;
      const recipientText =
        state.recipient.status === "ready"
          ? `${String(state.recipient.total)} recipient`
          : `${String(state.recipient.count)} recipient, too early`;
      const senderText =
        state.sender.status === "ready"
          ? `${String(state.sender.total)} sender`
          : `${String(state.sender.count)} sender, too early`;
      return `Reactions were read (${recipientText}; ${senderText}).`;
    }
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}

function captionForMeme(
  catalogue: Catalogue,
  artifact: MemeImageRecord,
):
  | { readonly ok: true; readonly caption: string }
  | { readonly ok: false; readonly issue: ReactionIssue } {
  if (artifact.provenance.kind === "drawn")
    return { ok: true, caption: artifact.provenance.sent.caption };
  const path = catalogue.conceptPath(artifact.key);
  const read = catalogue.readBytes(path);
  if (read.kind !== "read")
    return {
      ok: false,
      issue: {
        path,
        reason:
          read.kind === "unreadable"
            ? read.reason
            : "Concept file for handed-in meme is missing",
      },
    };
  if (sha256Of(read.bytes) !== artifact.provenance.conceptSha256)
    return {
      ok: false,
      issue: {
        path,
        reason: "Concept file SHA-256 does not match Artifact record",
      },
    };
  const json = parseStrictJson(read.bytes);
  if (json.kind !== "ok")
    return {
      ok: false,
      issue: { path, reason: "Concept file is not UTF-8 JSON" },
    };
  const parsed = parseConcept(json.value);
  if (!parsed.ok) return { ok: false, issue: { path, reason: parsed.cause } };
  return { ok: true, caption: parsed.value.caption };
}

async function loadBriefReactions(
  privateFolder: string | null,
  catalogue: Catalogue,
  lenses: readonly LensEntry<Lens>[],
): Promise<BriefReactions> {
  if (privateFolder === null) return { status: "no-private-folder" };
  const probe = readReactions(privateFolder, new Map());
  if (probe.status !== "read") return probe;
  const listed = await catalogue.list();
  if (listed.kind === "unlisted")
    return {
      status: "not-readable",
      path: listed.folder,
      reason: `catalogue folder cannot be listed (${listed.code})`,
    };
  const memes: BriefMemeFact[] = [];
  const imageSha256ByArtifact = new Map<string, string>();
  const unreadable: ReactionIssue[] = [];
  for (const entry of listed.artifacts) {
    if (entry.kind === "unreadable") {
      unreadable.push({ path: "catalogue/artifacts", reason: entry.reason });
      continue;
    }
    if (entry.kind !== "found") continue;
    const artifact = entry.value;
    if (artifact.kind !== "meme-image" || artifact.stage !== "final") continue;
    const caption = captionForMeme(catalogue, artifact);
    if (!caption.ok) {
      unreadable.push(caption.issue);
      continue;
    }
    imageSha256ByArtifact.set(artifact.key.text, artifact.imageSha256);
    memes.push({
      artifact: artifact.key,
      run: artifact.key.text.slice(4),
      caption: caption.caption,
      packs: artifact.provenance.settings.packs.map((pack) => pack.reference),
    });
  }
  const read = readReactions(privateFolder, imageSha256ByArtifact);
  if (read.status !== "read") return read;
  return reactionCountsFor({
    memes,
    reactions: read.reactions,
    lenses,
    unreadable: [...unreadable, ...read.unreadable],
    unreadableRecipientArtifacts: read.unreadableRecipientArtifacts,
  });
}

export function memeBrief(wiring: Wiring, catalogue: Catalogue) {
  return command({
    identity,
    route: ["meme", "brief"],
    summary:
      "Print the Joke brief for one or more Archetypes: Lenses, rules, examples, items with meanings, the Warmth rule, Reactions, and Concept shape. Changes nothing.",
    input: { ...emptyInput, options: [briefArchetypeFlag] },
    capabilities: {},
    stations: [
      unchangedStation(identity, "The Joke brief was built."),
      briefArchetypeRefusedStation(identity),
      packStation(identity),
    ],
    run: async (input, context) => {
      const refuse = (
        causeCode: "DOMAIN_ARCHETYPE_INVALID" | "DOMAIN_PACK_UNREADABLE",
        message: string,
      ) =>
        context.result(
          { commandIdentity: identity, causeCode },
          { message, data: null, effects: unchangedEffects },
        );
      const composed = resolveArchetypeNames(
        wiring,
        input["--archetype"],
        "required",
      );
      if (!composed.ok) return refuse(composed.causeCode, composed.message);
      const offLimits = briefOffLimitsOf(
        readStateOffLimits(wiring.stateRoot),
        composed.composed.offLimits,
      );
      const lenses: LensEntry<Lens>[] = [];
      if (composed.composed.lenses.delivery !== null)
        lenses.push(composed.composed.lenses.delivery);
      if (composed.composed.lenses.trick !== null)
        lenses.push(composed.composed.lenses.trick);
      const reactions = await loadBriefReactions(
        wiring.privateFolder,
        catalogue,
        lenses,
      );
      const brief = buildJokeBrief(
        composed.composed,
        wiring.archetypes,
        wiring.packs,
        offLimits,
        reactions,
      );
      if (!brief.ok)
        return refuse(
          brief.kind === "pack"
            ? "DOMAIN_PACK_UNREADABLE"
            : "DOMAIN_ARCHETYPE_INVALID",
          `${brief.cause}. ${brief.repair}`,
        );
      const names = brief.value.archetypes
        .map((entry) => entry.name)
        .join(", ");
      return context.result(
        {
          commandIdentity: identity,
          causeCode: "SUCCESS_UNCHANGED" satisfies keyof typeof commonCauses,
        },
        {
          message: `Joke brief for ${names}: write 3 Concepts, each in its own JSON file, then pass every file to one meme make plan. Ask a fresh reader who sees only the caption and the scene to say what the joke is (a miss is a warning, never a refusal). ${offLimitsBriefNote(offLimits)} ${reactionsBriefNote(reactions)}`,
          data: brief.value,
          effects: unchangedEffects,
        },
      );
    },
  });
}
