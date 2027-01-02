import { md5Of } from "../keep/rules.ts";
import type {
  ReadableFolderSetting,
  ReadablePutAnswer,
} from "../keep/rules.ts";
import { matchReadableYes, readableDayOf } from "../keep/readable/rules.ts";
import { readableFolderIsKeepFolderRefusal } from "../settings/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { completedFrom } from "./change-ending.ts";
import type { FinalChange, KeepPlan } from "./artifact-final.ts";
import type { KeptAddress } from "./keep-address.ts";
import { readableFolderFromState } from "./keep-settings.ts";
import { stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

export type ReadableCopyTarget = {
  readonly setting: ReadableFolderSetting;
  readonly folder: string;
  readonly where: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly md5: string;
};

export type ReadableCopySaved = {
  readonly name: string;
  readonly link: string;
};

export function resolveReadableTarget(input: {
  readonly wiring: Wiring;
  readonly setting: ReadableFolderSetting;
  readonly artifactKey: string;
  readonly baseName: string;
  readonly bytes: Uint8Array;
  readonly contentHash: string;
  readonly yes: string;
}):
  | { readonly ok: true; readonly target: ReadableCopyTarget | null }
  | CauseRefused<"DOMAIN_KEEP_REFUSED" | "DOMAIN_YES_MISMATCH"> {
  const {
    wiring,
    setting: settingName,
    artifactKey: key,
    baseName,
    bytes,
    contentHash,
    yes,
  } = input;
  const nothing = `This command promoted and kept nothing for ${key}`;
  const setting = readableFolderFromState(wiring.stateRoot, settingName);
  if (!setting.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${setting.cause}. ${setting.repair}`,
    };
  if (setting.value.folder === null) {
    return yes === contentHash
      ? { ok: true, target: null }
      : {
          ok: false,
          causeCode: "DOMAIN_YES_MISMATCH",
          message: `${nothing}: --yes does not match the Keep copy fingerprint. Run artifact promote plan ${key} to review it and get a fresh yes.`,
        };
  }
  const folder = setting.value.folder;
  const day = readableDayOf(key, wiring.clock);
  const matched = matchReadableYes({
    yes,
    contentHash,
    folder,
    baseName,
    day,
  });
  if (matched === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_YES_MISMATCH",
      message: `${nothing}: --yes does not match the Keep copy, ${settingName} and readable copy name. Run artifact promote plan ${key} to review it and get a fresh yes.`,
    };
  return {
    ok: true,
    target: {
      setting: settingName,
      folder,
      where: setting.value.where,
      fileName: matched,
      bytes,
      md5: md5Of(bytes),
    },
  };
}

export async function checkReadableBeforeWrite(
  keep: KeepPort,
  target: ReadableCopyTarget,
  artifactKey: string,
): Promise<
  | { readonly ok: true }
  | CauseRefused<"DOMAIN_KEEP_REFUSED" | "DOMAIN_STEP_FAILED">
> {
  if (keep.keepFolder !== undefined && target.folder === keep.keepFolder) {
    const refused = readableFolderIsKeepFolderRefusal(
      target.setting,
      target.where,
    );
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${refused.cause}. ${refused.repair}`,
    };
  }
  if (keep.lookReadable === undefined || keep.putReadable === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `This Keep Port does not support readable copies. Remove ${target.setting} from settings.json or use the Drive Keep Adapter.`,
    };
  const looked = await stepResult(() =>
    keep.lookReadable !== undefined
      ? keep.lookReadable({
          folder: target.folder,
          fileName: target.fileName,
          md5: target.md5,
          setting: target.setting,
        })
      : Promise.resolve({
          kind: "refused" as const,
          cause: "This Keep Port does not support readable copies",
          repair: `Remove ${target.setting} from settings.json or use the Drive Keep Adapter.`,
        }),
  );
  if (!looked.ok) return looked;
  if (looked.value.kind === "refused")
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${looked.value.cause}. ${looked.value.repair}`,
    };
  if (looked.value.file.kind === "taken")
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${target.fileName} was taken by another picture in ${looked.value.folderName} since the Plan. Run artifact promote plan ${artifactKey} again to get the next free name.`,
    };
  return { ok: true };
}

export async function keepReadableEffect(
  transaction: FinalChange,
  plan: KeepPlan,
  target: ReadableCopyTarget,
): Promise<
  | { readonly kind: "confirmed"; readonly saved: ReadableCopySaved }
  | { readonly kind: "unconfirmed" }
> {
  const { keep } = plan;
  if (keep.lookReadable === undefined || keep.putReadable === undefined)
    throw new Error("This Keep Port does not support readable copies.");
  const key = plan.preview.key.text;
  const placed = await completedFrom<ReadablePutAnswer>(
    (readBack) =>
      transaction.record(
        "keep.readable",
        async (recorded) => {
          plan.keepEffect.current = recorded;
          try {
            if (
              keep.lookReadable === undefined ||
              keep.putReadable === undefined
            )
              throw new Error(
                "This Keep Port does not support readable copies.",
              );
            const looked = await keep.lookReadable({
              folder: target.folder,
              fileName: target.fileName,
              md5: target.md5,
              setting: target.setting,
            });
            if (looked.kind === "refused")
              throw new Error(`${looked.cause}. ${looked.repair}`);
            if (looked.file.kind === "same")
              return {
                id: looked.file.id,
                fileName: target.fileName,
                link: looked.file.link,
              };
            if (looked.file.kind === "taken")
              throw new Error(
                `${target.fileName} was taken by another picture in ${looked.folderName} since the Plan. Run artifact promote plan ${key} again to get the next free name.`,
              );
            return await keep.putReadable({
              folder: target.folder,
              fileName: target.fileName,
              bytes: target.bytes,
              md5: target.md5,
              setting: target.setting,
            });
          } finally {
            plan.keepEffect.current = undefined;
          }
        },
        readBack,
      ),
    async ({ id }) => {
      if (keep.lookReadable === undefined) return false;
      const looked = await keep.lookReadable({
        folder: target.folder,
        fileName: target.fileName,
        md5: target.md5,
        id,
        setting: target.setting,
      });
      return looked.kind === "ready" && looked.file.kind === "same";
    },
  );
  return placed.kind === "confirmed"
    ? {
        kind: "confirmed",
        saved: { name: placed.value.fileName, link: placed.value.link },
      }
    : { kind: "unconfirmed" };
}

export function readableUnfinishedMessage(input: {
  readonly proof: {
    readonly transactionState: "partially-completed" | "unknown";
    readonly effects: {
      readonly completed: readonly string[];
      readonly uncertain: readonly string[];
      readonly remaining: readonly string[];
    };
  };
  readonly keyText: string;
  readonly body: string;
}): string {
  const { proof, keyText, body } = input;
  const keptCopy = proof.effects.completed.includes("keep.copy");
  const readableIncomplete =
    proof.effects.uncertain.includes("keep.readable") ||
    proof.effects.remaining.includes("keep.readable");
  const note =
    keptCopy && readableIncomplete
      ? `The Keep copy is saved, and ${keyText} is still a Preview. `
      : "";
  return `${note}${body}`;
}

export function readableKeptMessage(
  baseMessage: string,
  saved: KeptAddress,
  readable: ReadableCopySaved,
): string {
  const sealedPart =
    saved.link !== null ? ` Sealed copy: ${saved.link}` : saved.note;
  return `${baseMessage} Readable copy (${readable.name}): ${readable.link}${sealedPart}`;
}
