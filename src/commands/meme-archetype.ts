import { join, resolve } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import {
  findArchetypeByName,
  resolveArchetype,
  resolveMeme,
} from "../archetype/rules.ts";
import type {
  ArchetypeRefused,
  PlanImage,
  ResolvedMeme,
} from "../archetype/rules.ts";
import { requestFor } from "../concept/rules.ts";
import type {
  Concept,
  ImageReference,
  ImageRequest,
  ReferenceRole,
} from "../concept/rules.ts";
import {
  parsePictureBytes,
  pictureByteLimit,
} from "../handed-in/picture-bytes.ts";
import { sha256Of } from "../keep/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

type PlannedReferenceView = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly path: string;
};

type ResolvedMemePlan = {
  readonly ok: true;
  readonly composed: ResolvedMeme;
  readonly request: ImageRequest;
  readonly referenceViews: readonly PlannedReferenceView[];
};

type MemeComposeCause =
  | "DOMAIN_ARCHETYPE_INVALID"
  | "DOMAIN_PACK_UNREADABLE"
  | "DOMAIN_ITEM_INVALID";

function causeOf(kind: ArchetypeRefused["kind"]): MemeComposeCause {
  switch (kind) {
    case "archetype":
      return "DOMAIN_ARCHETYPE_INVALID";
    case "pack":
      return "DOMAIN_PACK_UNREADABLE";
    case "item":
      return "DOMAIN_ITEM_INVALID";
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

function readOneReferenceImage(
  image: PlanImage,
  packsFolder: string,
  reader: typeof readBytes,
):
  | {
      readonly ok: true;
      readonly reference: ImageReference;
      readonly view: PlannedReferenceView;
    }
  | CauseRefused<"DOMAIN_PACK_UNREADABLE"> {
  const refusePack = (
    cause: string,
    repair: string,
  ): CauseRefused<"DOMAIN_PACK_UNREADABLE"> => ({
    ok: false,
    causeCode: "DOMAIN_PACK_UNREADABLE",
    message: `${cause}. ${repair}`,
  });
  const read = reader(packsFolder, image.file, pictureByteLimit);
  switch (read.kind) {
    case "missing":
      return refusePack(
        `Pack ${image.pack} ${image.owner} image ${image.file} is missing`,
        `Restore ${image.file} in the packs folder for Pack ${image.pack}.`,
      );
    case "locked":
    case "unopened":
      return refusePack(
        `Pack ${image.pack} ${image.owner} image ${image.file} is unreadable (${read.code})`,
        `Check permissions and disk access for ${image.file} in Pack ${image.pack}.`,
      );
    case "refused":
      return refusePack(
        `Pack ${image.pack} ${image.owner} image ${image.file} is unreadable (${read.message})`,
        `Place a regular PNG file (not a symbolic link) at ${image.file} for Pack ${image.pack}.`,
      );
    case "read": {
      const actualSha256 = sha256Of(read.bytes);
      if (actualSha256 !== image.sha256)
        return refusePack(
          `Pack ${image.pack} ${image.owner} image ${image.file} has a different fingerprint (${actualSha256}, expected ${image.sha256})`,
          `Restore the matching ${image.file} or update the SHA-256 in Pack ${image.pack}.`,
        );
      const checked = parsePictureBytes(read.bytes);
      if (!checked.ok)
        return refusePack(
          `Pack ${image.pack} ${image.owner} image ${image.file} is not a PNG (${checked.cause})`,
          `Replace ${image.file} in Pack ${image.pack} with a valid PNG picture.`,
        );
      return {
        ok: true,
        reference: {
          role: image.role,
          sha256: image.sha256,
          bytes: read.bytes,
        },
        view: {
          role: image.role,
          sha256: image.sha256,
          path: join(resolve(packsFolder), image.file),
        },
      };
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

export function resolveMemePlan(
  wiring: Pick<Wiring, "archetypes" | "packs" | "packsFolder">,
  run: RunKey,
  concept: Concept,
  archetypeName: string | undefined,
  reader: typeof readBytes = readBytes,
): ResolvedMemePlan | CauseRefused<MemeComposeCause> {
  let composedArchetype = null;
  if (archetypeName !== undefined) {
    const found = findArchetypeByName(archetypeName, wiring.archetypes);
    if (!found.ok)
      return {
        ok: false,
        causeCode: causeOf(found.kind),
        message: `${found.cause}. ${found.repair}`,
      };
    const built = resolveArchetype(found.value, wiring.packs);
    if (!built.ok)
      return {
        ok: false,
        causeCode: causeOf(built.kind),
        message: `${built.cause}. ${built.repair}`,
      };
    composedArchetype = built.value;
  }
  const composed = resolveMeme(composedArchetype, concept);
  if (!composed.ok)
    return {
      ok: false,
      causeCode: causeOf(composed.kind),
      message: `${composed.cause}. ${composed.repair}`,
    };
  const references: ImageReference[] = [];
  const referenceViews: PlannedReferenceView[] = [];
  for (const image of composed.value.plannedImages) {
    const loaded = readOneReferenceImage(image, wiring.packsFolder, reader);
    if (!loaded.ok) return loaded;
    references.push(loaded.reference);
    referenceViews.push(loaded.view);
  }
  return {
    ok: true,
    composed: composed.value,
    request: requestFor(
      run,
      concept,
      composed.value.finishedPrompt,
      references,
    ),
    referenceViews,
  };
}

export function memePlanFields(input: {
  readonly run: string;
  readonly concept: Concept;
  readonly composed: ResolvedMeme;
  readonly referenceViews: readonly PlannedReferenceView[];
  readonly fingerprint: string;
  readonly yesCommand: readonly string[];
}) {
  return {
    run: input.run,
    caption: input.concept.caption,
    scene: input.concept.scene,
    finishedPrompt: input.composed.finishedPrompt,
    size: input.concept.size,
    quality: "medium" as const,
    archetypes: input.composed.settings.archetypes,
    packs: input.composed.packEntries,
    style: input.composed.style,
    items: input.composed.items,
    references: input.referenceViews,
    fingerprint: input.fingerprint,
    yesCommand: input.yesCommand,
  };
}
