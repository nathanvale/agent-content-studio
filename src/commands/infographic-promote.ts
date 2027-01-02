import { unchangedEffects } from "agent-cli-kernel";
import type { JsonValue, ProgramsCapability } from "agent-cli-kernel";
import { artifactKinds } from "../artifact/rules.ts";
import type { InfographicArtifact } from "../catalogue/artifact-record.ts";
import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { Ports } from "../shared/ports.ts";
import { infographicEndingText } from "./infographic-ending.ts";
import { infographicKeepPlan } from "./infographic-final.ts";
import { noteStateOf, noteText } from "./infographic-note.ts";
import { keptAddressFor } from "./keep-address.ts";
import { keepFor } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import { pinnedFolderFor } from "./promote-checks.ts";
import { planReadableCopy, readablePlanDetails } from "./readable-plan.ts";
import { readableKeptMessage } from "./readable-promote.ts";
import type { ReadableCopySaved } from "./readable-promote.ts";
import type { Wiring } from "./wiring.ts";

type KeptAddress = Awaited<ReturnType<typeof keptAddressFor>>;

type PromoteWords = {
  readonly refused: (message: string) => string;
  readonly unfinished: (message: string) => string;
  readonly kept: (
    message: string,
    saved: KeptAddress,
    readable: ReadableCopySaved | null,
  ) => string;
};

const plainWords: PromoteWords = {
  refused: (message) => message,
  unfinished: (message) => message,
  kept: (message, saved, readable) =>
    readable !== null
      ? readableKeptMessage(message, saved, readable)
      : `${message}${saved.note}`,
};

export function promoteWords(
  catalogue: Catalogue,
  artifact: string,
): PromoteWords {
  const found = artifactIn(catalogue, artifact);
  if (!found.ok || found.artifact.kind !== "infographic") return plainWords;
  const { key, stage, provenance } = found.artifact;
  const about = {
    name: provenance.keyMessage,
    picture: catalogue.imagePath(key, stage),
    studio: provenance.studio,
  };
  return {
    refused: (message) =>
      infographicEndingText(about, { kind: "not-kept", message }),
    unfinished: (message) =>
      infographicEndingText(about, { kind: "unfinished", message }),
    kept: (_message, saved, readable) =>
      readable === null
        ? infographicEndingText(
            {
              ...about,
              picture: saved.link ?? catalogue.imagePath(key, "final"),
            },
            { kind: "kept", note: saved.link === null ? saved.note : "" },
          )
        : infographicEndingText(
            { ...about, picture: null },
            {
              kind: "kept",
              note: saved.link === null ? saved.note : "",
              readable: {
                name: readable.name,
                link: readable.link,
                sealed: saved.link,
              },
            },
          ),
  };
}

export async function finishedInfographic(
  catalogue: Catalogue,
  adapter: Ports["keep"],
  programs: Parameters<typeof keepFor>[1],
  artifact: string,
) {
  const found = artifactIn(catalogue, artifact);
  if (
    !found.ok ||
    found.artifact.kind !== "infographic" ||
    found.artifact.stage !== "final"
  )
    return null;
  const { key } = found.artifact;
  const keep = await keepFor(adapter, programs, { current: undefined });
  const saved = keep.ok
    ? await keptAddressFor(catalogue, keep.port, key)
    : {
        link: null,
        note: ` Its link could not be looked up: ${keep.message}`,
      };
  return {
    message: promoteWords(catalogue, artifact).kept("", saved, null),
    data: null,
    effects: unchangedEffects,
  } as const;
}

export async function infographicPromotePlan<const Row extends JsonValue>(
  wiring: Wiring,
  catalogue: Catalogue,
  preview: InfographicArtifact,
  given: string | undefined,
  keepSettings: readonly Row[],
  inspect: ProgramsCapability["inspect"],
) {
  const { key, provenance } = preview;
  const refuse = <const C extends string>({
    causeCode,
    message,
  }: CauseRefused<C>): CauseRefused<C> => ({
    ok: false,
    causeCode,
    message: promoteWords(catalogue, key.text).refused(message),
  });
  const ready = infographicKeepPlan(catalogue, preview, given);
  if (!ready.ok) return refuse(ready);
  const { copy, description, descriptionFrom, imagePath } = ready;
  const pinned = pinnedFolderFor(catalogue, copy.contentHash);
  if (!pinned.ok) return refuse(pinned);
  const readable = await planReadableCopy({
    wiring,
    setting: "infographics-folder",
    artifactKey: key.text,
    baseName: ready.readableBaseName,
    bytes: ready.bytes,
    contentHash: copy.contentHash,
    inspect,
  });
  if ("ok" in readable) return refuse(readable);
  const details = readablePlanDetails(readable, copy.contentHash);
  const { plan } = artifactKinds[preview.kind];
  const note = noteStateOf(catalogue, preview);
  const saved =
    descriptionFrom === "saved" && given !== undefined && given !== description
      ? " An earlier try already saved a written description, so that one is used and yours is not."
      : "";
  const pretend =
    provenance.madeBy === "fake"
      ? " A pretend Studio made this picture, so a real Keep folder refuses it."
      : "";
  return {
    ok: true,
    facts: {
      message: `Infographic ${JSON.stringify(provenance.keyMessage)}. Picture: ${imagePath}. ${plan.finalText(key)}${saved}${noteText(provenance.sourceName, note)}${pretend}${details.messageNote}`,
      data: {
        artifact: key.text,
        keyMessage: provenance.keyMessage,
        image: imagePath,
        description,
        note,
        provenance,
        fingerprint: copy.contentHash,
        yesCommand: [
          "artifact",
          "promote",
          key.text,
          "--yes",
          details.yes,
          "--description",
          description,
        ],
        settings: provenance.settings,
        studioCalls: plan.studioCalls,
        keepCalls: plan.keepCalls,
        keepSettings,
        quota: plan.quota,
        ...details.dataFields,
      },
      effects: unchangedEffects,
    },
  } as const;
}
