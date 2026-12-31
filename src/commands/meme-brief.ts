import { join } from "node:path";
import { command, emptyInput, unchangedEffects } from "agent-cli-kernel";
import type { commonCauses } from "agent-cli-kernel";
import { buildJokeBrief } from "../archetype/brief.ts";
import { ArtifactKey, RunKey } from "../artifact/rules.ts";
import { parseMemeRun } from "../artifact/run-numbers.ts";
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
import { privateFolderExample } from "../settings/private-folder.ts";
import type { PrivateFolderSetting } from "../settings/private-folder.ts";
import { parseStrictJson } from "../shared/strict-text.ts";
import { folderProblemNote, resolveArchetypeNames } from "./meme-archetype.ts";
import { memePacksOf } from "./private-packs.ts";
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
      return `No private folder is set in ${state.path}, so no Reactions were read. ${state.repair}`;
    case "setting-unusable":
      return `The private-folder Setting is unusable (${state.cause}), so no Reactions were read. ${state.repair}`;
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

type DamagedMemeRecord = {
  readonly kind: "artifact" | "concept";
  readonly path: string;
  readonly reason: string;
  readonly imageSha256: string | null;
};

function damagedMemeIssue(
  record: DamagedMemeRecord,
  hasHealthyReaction: boolean,
): ReactionIssue {
  if (!hasHealthyReaction) return { path: record.path, reason: record.reason };
  const note =
    record.kind === "artifact"
      ? `the Reaction file itself was not checked because its meme's Artifact record cannot be read. Repair ${record.path}.`
      : `the Reaction file itself is fine and was left out only because its meme's Concept cannot be read. Repair ${record.path}.`;
  return { path: record.path, reason: `${record.reason}; ${note}` };
}

type ArtifactFactOutcome =
  | { readonly kind: "skip" }
  | {
      readonly kind: "meme";
      readonly meme: BriefMemeFact;
      readonly imageSha256: string;
    }
  | { readonly kind: "unreadable"; readonly issue: ReactionIssue }
  | {
      readonly kind: "damaged";
      readonly artifact: string;
      readonly record: DamagedMemeRecord;
    };

function loadArtifactFact(
  catalogue: Catalogue,
  name: string,
): ArtifactFactOutcome {
  if (!name.endsWith(".json") || name.endsWith(".guid.json"))
    return { kind: "skip" };
  const artifactPath = join(catalogue.root, "artifacts", name);
  const parsedKey = ArtifactKey.parse(name.slice(0, -".json".length));
  if (!parsedKey.ok)
    return {
      kind: "unreadable",
      issue: {
        path: artifactPath,
        reason: `artifacts/${name} is not a catalogue record`,
      },
    };
  const found = catalogue.artifact(parsedKey.value);
  if (found.kind === "missing") return { kind: "skip" };
  if (found.kind === "unreadable")
    return {
      kind: "damaged",
      artifact: parsedKey.value.text,
      record: {
        kind: "artifact",
        path: artifactPath,
        reason: found.reason,
        imageSha256: null,
      },
    };
  const artifact = found.value;
  if (artifact.kind !== "meme-image" || artifact.stage !== "final")
    return { kind: "skip" };
  const caption = captionForMeme(catalogue, artifact);
  if (!caption.ok)
    return {
      kind: "damaged",
      artifact: artifact.key.text,
      record: {
        kind: "concept",
        path: caption.issue.path,
        reason: caption.issue.reason,
        imageSha256: artifact.imageSha256,
      },
    };
  const runText = artifact.key.text.slice(4);
  const parsedRun = RunKey.parse(runText);
  const memeRun = parsedRun.ok
    ? parseMemeRun(parsedRun.value)
    : { meme: { text: runText }, number: 1 };
  return {
    kind: "meme",
    imageSha256: artifact.imageSha256,
    meme: {
      artifact: artifact.key,
      run: runText,
      meme: memeRun.meme.text,
      tryNumber: memeRun.number,
      caption: caption.caption,
      packs: artifact.provenance.settings.packs.map((pack) => pack.reference),
    },
  };
}

async function loadBriefReactions(
  setting: PrivateFolderSetting,
  catalogue: Catalogue,
  lenses: readonly LensEntry<Lens>[],
): Promise<BriefReactions> {
  if (setting.status === "not-set")
    return {
      status: "no-private-folder",
      path: setting.where,
      repair: `To set one, add ${privateFolderExample} to ${setting.where}, naming an existing folder outside this repository.`,
    };
  if (setting.status === "unusable")
    return {
      status: "setting-unusable",
      path: setting.where,
      cause: setting.cause,
      repair: setting.repair,
    };
  const privateFolder = setting.path;
  const probe = readReactions(privateFolder, new Map());
  if (probe.status !== "read") return probe;
  const listed = await catalogue.folderNames("artifacts");
  if (listed.kind === "unlisted")
    return {
      status: "not-readable",
      path: listed.folder,
      reason: `catalogue folder cannot be listed (${listed.code})`,
    };
  const memes: BriefMemeFact[] = [];
  const imageSha256ByArtifact = new Map<string, string>();
  const damagedRecords = new Map<string, DamagedMemeRecord>();
  const unreadable: ReactionIssue[] = [];
  for (const name of listed.names.toSorted()) {
    const outcome = loadArtifactFact(catalogue, name);
    switch (outcome.kind) {
      case "meme":
        imageSha256ByArtifact.set(
          outcome.meme.artifact.text,
          outcome.imageSha256,
        );
        memes.push(outcome.meme);
        break;
      case "unreadable":
        unreadable.push(outcome.issue);
        break;
      case "damaged":
        damagedRecords.set(outcome.artifact, outcome.record);
        break;
      case "skip":
        break;
      default: {
        const unhandled: never = outcome;
        return unhandled;
      }
    }
  }
  const read = readReactions(
    privateFolder,
    imageSha256ByArtifact,
    damagedRecords,
  );
  if (read.status !== "read") return read;
  const damagedIssues = [...damagedRecords.entries()].map(([key, record]) =>
    damagedMemeIssue(record, read.affectedDamagedArtifacts.has(key)),
  );
  return reactionCountsFor({
    memes,
    reactions: read.reactions,
    lenses,
    unreadable: [...unreadable, ...damagedIssues, ...read.unreadable],
    unexpected: read.unexpected,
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
      const packs = memePacksOf(wiring);
      const composed = resolveArchetypeNames(
        packs,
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
        wiring.privateFolder(),
        catalogue,
        lenses,
      );
      const brief = buildJokeBrief(
        composed.composed,
        packs.archetypes,
        packs.packs,
        offLimits,
        reactions,
      );
      if (!brief.ok)
        return refuse(
          brief.kind === "pack"
            ? "DOMAIN_PACK_UNREADABLE"
            : "DOMAIN_ARCHETYPE_INVALID",
          `${brief.cause}. ${brief.repair}${folderProblemNote(packs)}`,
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
