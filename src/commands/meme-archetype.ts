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
} from "../shared/picture-bytes.ts";
import { sha256Of } from "../keep/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";
import type { CauseRefused } from "./preflight.ts";
import { packsPart } from "./private-parts.ts";
import type { MemePacks } from "./private-packs.ts";
import type { ArchetypeRecord, ResolvedSettings } from "../settings/rules.ts";

type PlannedReferenceView = {
  readonly role: ReferenceRole;
  readonly sha256: string;
  readonly path: string;
};

export type PlannedMeme = ResolvedMeme & {
  readonly savedSettings?: ResolvedSettings;
};

type ResolvedMemePlan = {
  readonly ok: true;
  readonly composed: PlannedMeme;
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

export function folderProblemNote({ folderProblem }: MemePacks): string {
  return folderProblem === null
    ? ""
    : ` ${folderProblem.cause}. ${folderProblem.repair}`;
}

export function archetypeNamesOf(
  names: readonly string[] | undefined,
): readonly string[] {
  if (names === undefined || names.length === 0) return [];
  return [...new Set(names)].toSorted(byText);
}

export function resolveArchetypeNames(
  given: MemePacks,
  names: readonly string[],
  kind: ArchetypeFindKind = "optional",
):
  | { readonly ok: true; readonly composed: ResolvedArchetype }
  | CauseRefused<"DOMAIN_ARCHETYPE_INVALID" | "DOMAIN_PACK_UNREADABLE"> {
  const uniqueNames = archetypeNamesOf(names);
  const loaded: Archetype[] = [];
  for (const name of uniqueNames) {
    const found = findArchetypeByName(name, given.archetypes, kind);
    if (!found.ok)
      return {
        ok: false,
        causeCode:
          found.kind === "pack"
            ? "DOMAIN_PACK_UNREADABLE"
            : "DOMAIN_ARCHETYPE_INVALID",
        message: `${found.cause}. ${found.repair}${folderProblemNote(given)}`,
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
  const built = resolveArchetypes([first, ...rest], given.packs);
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

type ImagePlace = {
  readonly folder: string;
  readonly file: string;
  readonly shownPath: string;
  readonly what: string;
  readonly shownFile: string;
  readonly mustStripDetails: boolean;
};

function imagePlaceOf(image: PlanImage, given: MemePacks): ImagePlace {
  if (given.privatePacks?.references.has(image.pack) === true) {
    const file = join(packsPart, image.file);
    return {
      folder: given.privatePacks.folder,
      file,
      shownPath: file,
      what: `Private Pack ${image.pack} ${image.role} image`,
      shownFile: `the ${image.role} image`,
      mustStripDetails: true,
    };
  }
  return {
    folder: given.packsFolder,
    file: image.file,
    shownPath: join(resolve(given.packsFolder), image.file),
    what: `Pack ${image.pack} ${image.owner} image ${image.file}`,
    shownFile: image.file,
    mustStripDetails: false,
  };
}

function readOneReferenceImage(
  image: PlanImage,
  place: ImagePlace,
):
  | {
      readonly ok: true;
      readonly reference: ImageReference;
      readonly view: PlannedReferenceView;
    }
  | CauseRefused<"DOMAIN_PACK_UNREADABLE"> {
  const { what, shownFile } = place;
  const refusePack = (
    cause: string,
    repair: string,
  ): CauseRefused<"DOMAIN_PACK_UNREADABLE"> => ({
    ok: false,
    causeCode: "DOMAIN_PACK_UNREADABLE",
    message: `${what} ${cause}. ${repair}`,
  });
  const read = readBytes(place.folder, place.file, pictureByteLimit);
  switch (read.kind) {
    case "missing":
      return refusePack(
        "is missing",
        `Restore ${shownFile} in the packs folder for Pack ${image.pack}.`,
      );
    case "locked":
    case "unopened":
      return refusePack(
        `is unreadable (${read.code})`,
        `Check permissions and disk access for ${shownFile} in Pack ${image.pack}.`,
      );
    case "refused":
      return refusePack(
        place.mustStripDetails
          ? "is not a regular file of at most 20 MiB with no symbolic or hard link"
          : `is unreadable (${read.message})`,
        `Place a regular PNG file (not a symbolic link${place.mustStripDetails ? ", not a hard link, at most 20 MiB" : ""}) at ${shownFile} for Pack ${image.pack}.`,
      );
    case "read": {
      const actualSha256 = sha256Of(read.bytes);
      if (actualSha256 !== image.sha256)
        return refusePack(
          `has a different fingerprint (${actualSha256}, expected ${image.sha256})`,
          `Restore the matching ${shownFile} or update the SHA-256 in Pack ${image.pack}.`,
        );
      const checked = parsePictureBytes(read.bytes);
      if (!checked.ok)
        return refusePack(
          `is not a PNG (${checked.cause})`,
          `Replace ${shownFile} in Pack ${image.pack} with a valid PNG picture.`,
        );
      const bytes = place.mustStripDetails ? checked.value : read.bytes;
      const sha256 = sha256Of(bytes);
      return {
        ok: true,
        reference: { role: image.role, sha256, bytes },
        view: { role: image.role, sha256, path: place.shownPath },
      };
    }
    default: {
      const unhandled: never = read;
      return unhandled;
    }
  }
}

function sentStyle(
  style: ResolvedMeme["style"],
  views: readonly PlannedReferenceView[],
): ResolvedMeme["style"] {
  const sent = views.find(({ role }) => role === "style");
  return style === null || sent === undefined
    ? style
    : { ...style, imageSha256: sent.sha256 };
}

function savedSettingsFor(
  settings: ResolvedSettings,
  { privatePacks }: MemePacks,
): ResolvedSettings {
  if (privatePacks === null) return settings;
  const { references, archetypeSha256s } = privatePacks;
  const marked = (archetype: ArchetypeRecord): ArchetypeRecord => {
    const privateSha256 = archetypeSha256s.get(
      `${archetype.name}@${String(archetype.version)}`,
    );
    return privateSha256 === undefined
      ? archetype
      : { ...archetype, privateSha256 };
  };
  const [first, ...rest] = settings.archetypes;
  return {
    ...settings,
    archetypes: [marked(first), ...rest.map(marked)],
    packs: settings.packs.map((pack) =>
      references.has(pack.reference) ? { ...pack, private: true } : pack,
    ),
  };
}

export function resolveMemePlan(
  given: MemePacks,
  run: RunKey,
  concept: Concept,
  archetypeNames: readonly string[] | undefined,
): ResolvedMemePlan | CauseRefused<MemeComposeCause> {
  const uniqueNames = archetypeNamesOf(archetypeNames);
  let composedArchetype: ResolvedArchetype | null = null;
  if (uniqueNames.length > 0) {
    const built = resolveArchetypeNames(given, uniqueNames);
    if (!built.ok) return built;
    composedArchetype = built.composed;
  }
  const composed = resolveMeme(
    composedArchetype,
    concept,
    given.archetypes,
    given.packs,
  );
  if (!composed.ok)
    return {
      ok: false,
      causeCode: archetypeComposeCause(composed.kind),
      message: `${composed.cause}. ${composed.repair}${folderProblemNote(given)}`,
    };
  const references: ImageReference[] = [];
  const referenceViews: PlannedReferenceView[] = [];
  for (const image of composed.value.plannedImages) {
    const loaded = readOneReferenceImage(image, imagePlaceOf(image, given));
    if (!loaded.ok) return loaded;
    references.push(loaded.reference);
    referenceViews.push(loaded.view);
  }
  return {
    ok: true,
    composed: {
      ...composed.value,
      style: sentStyle(composed.value.style, referenceViews),
      savedSettings: savedSettingsFor(composed.value.settings, given),
    },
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
