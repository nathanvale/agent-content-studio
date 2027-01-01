import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import { planTextOf } from "../concept/rules.ts";
import type {
  Concept,
  ImageRequest,
  ImageRunStudio,
} from "../concept/rules.ts";
import { storedMemeAnswerOf } from "../handed-in/answer-picture.ts";
import type { AnswerPicture } from "../handed-in/answer-picture.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, plainTextOf } from "../pack/rules.ts";
import { settingsOf } from "../setup/rules.ts";
import type { ImageStudioPort } from "../shared/ports.ts";
import { readSettingsLayer } from "./keep-settings.ts";
import {
  archetypeNamesOf,
  resolveAnswerPicture,
  resolveMemePlan,
} from "./meme-archetype.ts";
import type { PlannedMeme } from "./meme-archetype.ts";
import { nothingByCommand } from "./meme-make-text.ts";
import type { CauseRefused } from "./preflight.ts";
import type { MemePacks } from "./private-packs.ts";

const maxArchetypeNameLength = 64;

type DefaultArchetypeSetting =
  | { readonly kind: "not-set" }
  | { readonly kind: "set"; readonly name: string }
  | {
      readonly kind: "invalid";
      readonly cause: string;
      readonly repair: string;
    }
  | {
      readonly kind: "not-read";
      readonly cause: string;
      readonly repair: string;
    };

function readDefaultArchetype(stateRoot: string): DefaultArchetypeSetting {
  const where = join(stateRoot, "settings.json");
  const layer = readSettingsLayer(stateRoot);
  switch (layer.kind) {
    case "unopened":
      return {
        kind: "not-read",
        cause: `the user Settings file at ${where} cannot be read (${layer.code})`,
        repair: `Check ${where} and its disk, then run this command again.`,
      };
    case "locked":
      return {
        kind: "not-read",
        cause: `the user Settings file at ${where} cannot be read (${layer.code})`,
        repair: `Give your user read permission on ${where} (or move it aside), then run this command again.`,
      };
    case "refused":
      return {
        kind: "not-read",
        cause: `the user Settings file at ${where} cannot be read (${layer.reason})`,
        repair: `Replace ${where} with a regular file of at most 64 KiB, then run this command again.`,
      };
    case "unreadable":
      return {
        kind: "not-read",
        cause: `the user Settings file at ${where} is not UTF-8 JSON`,
        repair: `Rewrite ${where} as a JSON object, then run this command again.`,
      };
    case "read": {
      if (layer.value === undefined) return { kind: "not-set" };
      const settings = settingsOf(layer.value);
      if (settings === undefined)
        return {
          kind: "not-read",
          cause: `the user Settings file at ${where} is not a JSON object`,
          repair: `Rewrite ${where} as a JSON object, then run this command again.`,
        };
      const raw = fieldOf(settings, "default-archetype");
      if (raw === undefined) return { kind: "not-set" };
      const name = plainTextOf(raw, maxArchetypeNameLength);
      if (name === undefined)
        return {
          kind: "invalid",
          cause: `The default-archetype Setting in ${where} must be one Archetype name of 1 to ${String(maxArchetypeNameLength)} characters on one line with no control characters`,
          repair: `Fix or remove "default-archetype" in ${where}, or pass --archetype explicitly.`,
        };
      return { kind: "set", name };
    }
    default: {
      const unhandled: never = layer;
      return unhandled;
    }
  }
}

type PlanArchetypeSelection =
  | {
      readonly ok: true;
      readonly names: readonly string[];
      readonly defaultArchetype: string | null;
      readonly notice: string;
    }
  | CauseRefused<"DOMAIN_ARCHETYPE_INVALID">;

export function planArchetypeFromSettings(
  stateRoot: string,
  given: readonly string[] | undefined,
): PlanArchetypeSelection {
  const explicit = archetypeNamesOf(given);
  if (explicit.length > 0)
    return { ok: true, names: explicit, defaultArchetype: null, notice: "" };
  const setting = readDefaultArchetype(stateRoot);
  switch (setting.kind) {
    case "not-set":
      return { ok: true, names: [], defaultArchetype: null, notice: "" };
    case "set":
      return {
        ok: true,
        names: [setting.name],
        defaultArchetype: setting.name,
        notice: ` Archetype ${setting.name} comes from your default-archetype Setting.`,
      };
    case "invalid":
      return {
        ok: false,
        causeCode: "DOMAIN_ARCHETYPE_INVALID",
        message: `${setting.cause}. ${setting.repair}`,
      };
    case "not-read":
      return {
        ok: true,
        names: [],
        defaultArchetype: null,
        notice: ` The default-archetype Setting could not be read (${setting.cause}). ${setting.repair}`,
      };
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}

export function archetypeSettingRefusalMessage(
  message: string,
  defaultArchetype: string | null,
  causeCode: string,
): string {
  return defaultArchetype !== null && causeCode === "DOMAIN_ARCHETYPE_INVALID"
    ? `${message} This Archetype name came from your default-archetype Setting.`
    : message;
}

type MakeRequestCause =
  | "DOMAIN_ARCHETYPE_INVALID"
  | "DOMAIN_ITEM_INVALID"
  | "DOMAIN_JOKE_INVALID"
  | "DOMAIN_ORIGINAL_UNREADABLE"
  | "DOMAIN_PACK_UNREADABLE"
  | "DOMAIN_YES_MISMATCH";

type MakeRequestResolved =
  | {
      readonly ok: true;
      readonly composed: PlannedMeme;
      readonly request: ImageRequest;
      readonly requestSha256: string;
      readonly planText: string;
      readonly answerPicture: AnswerPicture | null;
    }
  | CauseRefused<MakeRequestCause>;

function composeMakeRequest(input: {
  readonly workingFolder: string;
  readonly conceptPath: string;
  readonly packs: MemePacks;
  readonly run: RunKey;
  readonly concept: Concept;
  readonly archetype: readonly string[] | undefined;
  readonly imageStudio: ImageRunStudio;
  readonly studioKind: ImageStudioPort["capabilities"]["kind"];
  readonly yes: string;
}): MakeRequestResolved {
  const {
    workingFolder,
    conceptPath,
    packs,
    run,
    concept,
    archetype,
    imageStudio,
    studioKind,
    yes,
  } = input;
  const planned = resolveMemePlan(packs, run, concept, archetype);
  if (!planned.ok) return planned;
  const answer = resolveAnswerPicture(
    workingFolder,
    conceptPath,
    concept,
    planned.request.references,
  );
  if (!answer.ok) return answer;
  const { answerPicture } = answer;
  const planText = planTextOf(planned.request, imageStudio, {
    archetypes: planned.composed.settings.archetypes,
    packs: planned.composed.settings.packs,
    items: planned.composed.items,
    joke: concept.joke,
    answers: answerPicture === null ? null : storedMemeAnswerOf(answerPicture),
  });
  const requestSha256 = sha256Of(new TextEncoder().encode(planText));
  if (yes !== requestSha256)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${nothingByCommand(studioKind)}: the yes is for a different request. The Concept,${answerPicture === null ? "" : " the original it answers,"} Archetype, Packs, reference images, Run key or picture details are not the ones that were shown.`,
    };
  return {
    ok: true,
    composed: planned.composed,
    request: planned.request,
    requestSha256,
    planText,
    answerPicture,
  };
}

export function resolveMakeRequest(input: {
  readonly stateRoot: string;
  readonly workingFolder: string;
  readonly conceptPath: string;
  readonly packs: MemePacks;
  readonly run: RunKey;
  readonly concept: Concept;
  readonly archetype: readonly string[] | undefined;
  readonly imageStudio: ImageRunStudio;
  readonly studioKind: ImageStudioPort["capabilities"]["kind"];
  readonly yes: string;
}): MakeRequestResolved {
  const explicit = archetypeNamesOf(input.archetype);
  if (explicit.length > 0)
    return composeMakeRequest({ ...input, archetype: explicit });
  const plain = composeMakeRequest({ ...input, archetype: undefined });
  if (plain.ok) return plain;
  const setting = readDefaultArchetype(input.stateRoot);
  switch (setting.kind) {
    case "not-set":
      return plain;
    case "invalid":
      return {
        ok: false,
        causeCode: plain.causeCode,
        message: `${plain.message} ${setting.cause}. ${setting.repair}`,
      };
    case "not-read":
      return {
        ok: false,
        causeCode: plain.causeCode,
        message: `${plain.message} The default-archetype Setting could not be read (${setting.cause}). ${setting.repair}`,
      };
    case "set": {
      const fromDefault = composeMakeRequest({
        ...input,
        archetype: [setting.name],
      });
      return fromDefault.ok
        ? fromDefault
        : {
            ok: false,
            causeCode: fromDefault.causeCode,
            message: archetypeSettingRefusalMessage(
              fromDefault.message,
              setting.name,
              fromDefault.causeCode,
            ),
          };
    }
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}
