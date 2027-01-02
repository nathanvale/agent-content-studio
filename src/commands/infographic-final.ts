import { RunKey } from "../artifact/rules.ts";
import type { ArtifactKey } from "../artifact/rules.ts";
import { sentPictureOf, sentPicturePath } from "../catalogue/sent-picture.ts";
import { hasSentRecord } from "../catalogue/sent-record.ts";
import type { InfographicArtifact } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { writtenDescriptionFrom } from "../infographic/rules.ts";
import { readableInfographicBaseNameOf } from "../keep/readable/rules.ts";
import { keepCopyFor, sha256Of } from "../keep/rules.ts";
import type { KeepCopy } from "../keep/rules.ts";
import { decodeStrict } from "../shared/strict-text.ts";
import type { FinalPlan } from "./artifact-final.ts";
import { pictureFinal } from "./picture-final.ts";
import type { CauseRefused } from "./preflight.ts";
import { resolveReadableTarget } from "./readable-promote.ts";
import type { Wiring } from "./wiring.ts";

type Unreadable = CauseRefused<"DOMAIN_STATE_UNREADABLE">;

function unreadable(key: ArtifactKey, what: string): Unreadable {
  return {
    ok: false,
    causeCode: "DOMAIN_STATE_UNREADABLE",
    message: `The ${what} of ${key.text} cannot be read from user state, or it changed after it was saved. Restore it, or make a new one with infographic make plan.`,
  };
}

function sentCopyPath(
  { root }: Catalogue,
  key: ArtifactKey,
  imageSha256: string,
): string | null {
  const run = RunKey.parse(key.text.slice("art-".length));
  if (!run.ok) return null;
  for (let number = 1; hasSentRecord(root, run.value, number); number += 1) {
    const attempt = { run: run.value, number };
    const copy = sentPictureOf(root, attempt, "picture");
    if (copy.kind === "read" && sha256Of(copy.image) === imageSha256)
      return sentPicturePath(root, attempt, "picture");
  }
  return null;
}

type SavedInfographic = {
  readonly ok: true;
  readonly image: Uint8Array;
  readonly imagePath: string;
  readonly note: Uint8Array;
  readonly noteText: string;
};

export function savedInfographic(
  catalogue: Catalogue,
  { key, stage, imageSha256, provenance }: InfographicArtifact,
): SavedInfographic | Unreadable {
  const imagePath = catalogue.imagePath(key, stage);
  const image = catalogue.readBytes(imagePath);
  if (image.kind !== "read" || sha256Of(image.bytes) !== imageSha256) {
    const copy = sentCopyPath(catalogue, key, imageSha256);
    return copy === null
      ? unreadable(key, "picture")
      : {
          ok: false,
          causeCode: "DOMAIN_STATE_UNREADABLE",
          message: `The picture of ${key.text} cannot be read from user state, or it changed after it was saved. An exact copy is at ${copy}. Copy that file to ${imagePath}, then run this command again.`,
        };
  }
  const note = catalogue.readBytes(catalogue.sourcePath(key));
  if (note.kind !== "read" || sha256Of(note.bytes) !== provenance.sourceSha256)
    return unreadable(key, "note");
  const decoded = decodeStrict(note.bytes);
  return decoded.kind === "ok"
    ? {
        ok: true,
        image: image.bytes,
        imagePath,
        note: note.bytes,
        noteText: decoded.text,
      }
    : unreadable(key, "note");
}

type Described =
  | {
      readonly ok: true;
      readonly description: string;
      readonly from: "saved" | "given";
    }
  | Unreadable
  | CauseRefused<"DOMAIN_DESCRIPTION_REFUSED">;

function descriptionOf(
  catalogue: Catalogue,
  key: ArtifactKey,
  given: string | undefined,
): Described {
  const saved = catalogue.readBytes(catalogue.descriptionPath(key));
  if (saved.kind === "unreadable")
    return unreadable(key, "written description");
  if (saved.kind === "read") {
    const decoded = decodeStrict(saved.bytes);
    const description =
      decoded.kind === "ok" ? writtenDescriptionFrom(decoded.text) : undefined;
    return description === undefined
      ? unreadable(key, "written description")
      : { ok: true, description, from: "saved" };
  }
  const refused = (message: string) =>
    ({ ok: false, causeCode: "DOMAIN_DESCRIPTION_REFUSED", message }) as const;
  const add = `add --description "what the picture shows, in a few sentences" to artifact promote plan ${key.text}. infographic check ${key.text} asks for it.`;
  if (given === undefined)
    return refused(`${key.text} has no written description yet: ${add}`);
  const description = writtenDescriptionFrom(given);
  return description === undefined
    ? refused(
        `The written description must be plain text on one line, with no empty ends: ${add}`,
      )
    : { ok: true, description, from: "given" };
}

type InfographicKeepReady = {
  readonly ok: true;
  readonly bytes: Uint8Array;
  readonly imagePath: string;
  readonly finalPath: string;
  readonly readableBaseName: string;
  readonly description: string;
  readonly descriptionFrom: "saved" | "given";
  readonly copy: KeepCopy;
  readonly parts: Pick<
    InfographicArtifact,
    "kind" | "imageSha256" | "provenance"
  >;
  readonly beforeKeep: () => Promise<void>;
};

export function infographicKeepPlan(
  catalogue: Catalogue,
  record: InfographicArtifact,
  given?: string,
):
  | InfographicKeepReady
  | Unreadable
  | CauseRefused<"DOMAIN_DESCRIPTION_REFUSED"> {
  const { key, kind, imageSha256, provenance } = record;
  const saved = savedInfographic(catalogue, record);
  if (!saved.ok) return saved;
  const described = descriptionOf(catalogue, key, given);
  if (!described.ok) return described;
  const { description, from } = described;
  const encoder = new TextEncoder();
  const { outline } = provenance;
  const copy = keepCopyFor({
    kind,
    artifact: key.text,
    bytes: saved.image,
    sourceText: saved.note,
    provenance,
    extraFiles: [
      { path: "data/description.txt", bytes: encoder.encode(description) },
      ...(outline === null
        ? []
        : [
            {
              path: "data/outline.json",
              bytes: encoder.encode(`${JSON.stringify(outline, null, 2)}\n`),
            },
          ]),
    ],
    madeBy: provenance.madeBy,
  });
  return {
    ok: true,
    bytes: saved.image,
    imagePath: saved.imagePath,
    finalPath: catalogue.imagePath(key, "final"),
    readableBaseName: readableInfographicBaseNameOf({
      noteText: saved.noteText,
      keyMessage: provenance.keyMessage,
    }),
    description,
    descriptionFrom: from,
    copy,
    parts: { kind, imageSha256, provenance },
    beforeKeep: async () => {
      await catalogue.createDescription(key, description);
      const back = descriptionOf(catalogue, key, undefined);
      if (!back.ok || back.description !== description)
        throw new Error(
          `The written description of ${key.text} could not be read back after saving it.`,
        );
    },
  };
}

export function infographicImageFinal(
  wiring: Wiring,
  catalogue: Catalogue,
  preview: InfographicArtifact,
  given: {
    readonly yes: string | undefined;
    readonly description: string | undefined;
  },
): FinalPlan {
  return pictureFinal(
    {
      words: { approving: "an infographic", record: "an infographic" },
      previewOf: (record) => (record.kind === "infographic" ? record : null),
      filesOf: (record) => {
        const planned = infographicKeepPlan(
          catalogue,
          record,
          given.description,
        );
        if (
          planned.ok &&
          planned.descriptionFrom === "saved" &&
          given.description !== undefined &&
          given.description !== planned.description
        )
          return {
            ok: false,
            causeCode: "DOMAIN_DESCRIPTION_REFUSED",
            message: `An earlier try already saved a written description for ${record.key.text}, so this command kept nothing. Run artifact promote plan ${record.key.text} to see the saved written description and the command that keeps it.`,
          };
        return planned;
      },
      checkYes: (record, files, givenYes) => {
        const resolved = resolveReadableTarget({
          wiring,
          setting: "infographics-folder",
          artifactKey: record.key.text,
          baseName: files.readableBaseName,
          bytes: files.bytes,
          contentHash: files.copy.contentHash,
          yes: givenYes,
        });
        return resolved.ok ? { ok: true, readable: resolved.target } : resolved;
      },
    },
    preview,
    given.yes,
  );
}
