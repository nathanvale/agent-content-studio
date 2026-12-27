import { dirname, join, resolve } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import { resolveMeme } from "../archetype/compose.ts";
import type { PlanImage, ResolvedMeme } from "../archetype/compose.ts";
import {
  byText,
  findArchetypeByName,
  resolveArchetypes,
} from "../archetype/rules.ts";
import type {
  Archetype,
  ArchetypeFindKind,
  ArchetypeRefused,
  ResolvedArchetype,
} from "../archetype/rules.ts";
import { requestFor } from "../concept/rules.ts";
import type {
  Concept,
  ImageReference,
  ImageRequest,
  ReferenceRole,
} from "../concept/rules.ts";
import {
  answerMatchesReference,
  readAnswerPicture,
} from "../handed-in/answer-picture.ts";
import type { AnswerPicture } from "../handed-in/answer-picture.ts";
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
  | "DOMAIN_ITEM_INVALID"
  | "DOMAIN_JOKE_INVALID";

function archetypeComposeCause(
  kind: ArchetypeRefused["kind"],
): MemeComposeCause {
  switch (kind) {
    case "archetype":
      return "DOMAIN_ARCHETYPE_INVALID";
    case "pack":
      return "DOMAIN_PACK_UNREADABLE";
    case "item":
      return "DOMAIN_ITEM_INVALID";
    case "joke":
      return "DOMAIN_JOKE_INVALID";
    default: {
      const unhandled: never = kind;
      return unhandled;
    }
  }
}

export function archetypeNamesOf(
  names: readonly string[] | undefined,
): readonly string[] {
  if (names === undefined || names.length === 0) return [];
  return [...new Set(names)].toSorted(byText);
}

export function resolveArchetypeNames(
  wiring: Pick<Wiring, "archetypes" | "packs">,
  names: readonly string[],
  kind: ArchetypeFindKind = "optional",
):
  | { readonly ok: true; readonly composed: ResolvedArchetype }
  | CauseRefused<"DOMAIN_ARCHETYPE_INVALID" | "DOMAIN_PACK_UNREADABLE"> {
  const uniqueNames = archetypeNamesOf(names);
  const loaded: Archetype[] = [];
  for (const name of uniqueNames) {
    const found = findArchetypeByName(name, wiring.archetypes, kind);
    if (!found.ok)
      return {
        ok: false,
        causeCode:
          found.kind === "pack"
            ? "DOMAIN_PACK_UNREADABLE"
            : "DOMAIN_ARCHETYPE_INVALID",
        message: `${found.cause}. ${found.repair}`,
      };
    loaded.push(found.value);
  }
  const [first, ...rest] = loaded;
  if (first === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_ARCHETYPE_INVALID",
      message: "No Archetype was given. Pass at least one --archetype.",
    };
  const built = resolveArchetypes([first, ...rest], wiring.packs);
  if (!built.ok)
    return {
      ok: false,
      causeCode:
        built.kind === "pack"
          ? "DOMAIN_PACK_UNREADABLE"
          : "DOMAIN_ARCHETYPE_INVALID",
      message: `${built.cause}. ${built.repair}`,
    };
  return { ok: true, composed: built.value };
}

function readOneReferenceImage(
  image: PlanImage,
  packsFolder: string,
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
  const read = readBytes(packsFolder, image.file, pictureByteLimit);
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
  archetypeNames: readonly string[] | undefined,
): ResolvedMemePlan | CauseRefused<MemeComposeCause> {
  const uniqueNames = archetypeNamesOf(archetypeNames);
  let composedArchetype: ResolvedArchetype | null = null;
  if (uniqueNames.length > 0) {
    const built = resolveArchetypeNames(wiring, uniqueNames);
    if (!built.ok) return built;
    composedArchetype = built.composed;
  }
  const composed = resolveMeme(
    composedArchetype,
    concept,
    wiring.archetypes,
    wiring.packs,
  );
  if (!composed.ok)
    return {
      ok: false,
      causeCode: archetypeComposeCause(composed.kind),
      message: `${composed.cause}. ${composed.repair}`,
    };
  const references: ImageReference[] = [];
  const referenceViews: PlannedReferenceView[] = [];
  for (const image of composed.value.plannedImages) {
    const loaded = readOneReferenceImage(image, wiring.packsFolder);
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

export function resolveAnswerPicture(
  workingFolder: string,
  conceptPath: string,
  concept: Concept,
  references: readonly ImageReference[],
):
  | { readonly ok: true; readonly answerPicture: AnswerPicture | null }
  | CauseRefused<"DOMAIN_ORIGINAL_UNREADABLE"> {
  if (concept.answers === null) return { ok: true, answerPicture: null };
  const conceptFolder = dirname(resolve(workingFolder, conceptPath));
  const loaded = readAnswerPicture(conceptFolder, concept.answers);
  if (!loaded.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: `${loaded.cause}. ${loaded.repair}`,
    };
  if (
    references.some((reference) =>
      answerMatchesReference(loaded.value, reference.bytes),
    )
  )
    return {
      ok: false,
      causeCode: "DOMAIN_ORIGINAL_UNREADABLE",
      message: `The original picture ${JSON.stringify(loaded.value.original)} matches a Pack reference image. Choose a different Pack or remove the matching reference image.`,
    };
  return { ok: true, answerPicture: loaded.value };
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
    joke: input.concept.joke,
    why: input.concept.why,
    fingerprint: input.fingerprint,
    yesCommand: input.yesCommand,
  };
}
