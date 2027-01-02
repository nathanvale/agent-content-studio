import type { ProgramsCapability } from "agent-cli-kernel";
import { md5Of } from "../keep/rules.ts";
import type { ReadableFolderSetting } from "../keep/rules.ts";
import {
  readableCandidateNames,
  readableDayOf,
  readableVersionLimit,
  readableYesSha256,
} from "../keep/readable/rules.ts";
import { readableFolderIsKeepFolderRefusal } from "../settings/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { readableFolderFromState } from "./keep-settings.ts";
import { keepInspectFor, stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

type PlannedReadableCopy =
  | {
      readonly kind: "unset";
      readonly note: string;
      readonly messageNote: string;
    }
  | {
      readonly kind: "planned";
      readonly folder: string;
      readonly folderName: string;
      readonly shared: boolean;
      readonly fileName: string;
      readonly yes: string;
    }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_KEEP_REFUSED">;

function readableSettingWords(setting: ReadableFolderSetting): {
  readonly noun: string;
  readonly renameHint: string;
  readonly unsetMessage: string;
} {
  switch (setting) {
    case "memes-folder":
      return {
        noun: "meme",
        renameHint:
          "Give the Concept a different name, or rename an older copy in Drive",
        unsetMessage: "",
      };
    case "infographics-folder":
      return {
        noun: "infographic",
        renameHint: "Rename an older copy in Drive",
        unsetMessage:
          " No readable copy will be made, because the infographics-folder Setting is not set.",
      };
    default: {
      const unhandled: never = setting;
      return unhandled;
    }
  }
}

async function findFreeReadableName(input: {
  readonly port: KeepPort;
  readonly setting: ReadableFolderSetting;
  readonly folder: string;
  readonly baseName: string;
  readonly day: string;
  readonly md5: string;
  readonly contentHash: string;
  readonly artifactKey: string;
}): Promise<PlannedReadableCopy> {
  const {
    port,
    setting,
    folder,
    baseName,
    day,
    md5,
    contentHash,
    artifactKey,
  } = input;
  const words = readableSettingWords(setting);
  const candidates = readableCandidateNames(baseName, day);
  let lastFolderName = folder;
  for (const fileName of candidates) {
    const looked = await stepResult(() =>
      port.lookReadable !== undefined
        ? port.lookReadable({ folder, fileName, md5, setting })
        : Promise.resolve({
            kind: "refused" as const,
            cause: "This Keep Port does not support readable copies",
            repair: `Remove ${setting} from settings.json or use the Drive Keep Adapter.`,
          }),
    );
    if (!looked.ok)
      return {
        ok: false,
        causeCode: "DOMAIN_KEEP_REFUSED",
        message: `${looked.message} Check that Drive is reachable, then run this command again.`,
      };
    if (looked.value.kind === "refused")
      return {
        ok: false,
        causeCode: "DOMAIN_KEEP_REFUSED",
        message: `${looked.value.cause}. ${looked.value.repair}`,
      };
    lastFolderName = looked.value.folderName;
    if (looked.value.file.kind === "free" || looked.value.file.kind === "same")
      return {
        kind: "planned",
        folder,
        folderName: looked.value.folderName,
        shared: looked.value.shared,
        fileName,
        yes: readableYesSha256({ contentHash, folder, fileName }),
      };
  }
  const first = candidates[0] ?? "";
  const last = candidates[candidates.length - 1] ?? "";
  return {
    ok: false,
    causeCode: "DOMAIN_KEEP_REFUSED",
    message: `All ${String(readableVersionLimit)} readable copy names from ${first} to ${last} are already taken in ${lastFolderName}. ${words.renameHint}, then run artifact promote plan ${artifactKey} again.`,
  };
}

export async function planReadableCopy(input: {
  readonly wiring: Wiring;
  readonly setting: ReadableFolderSetting;
  readonly artifactKey: string;
  readonly baseName: string;
  readonly bytes: Uint8Array;
  readonly contentHash: string;
  readonly inspect: ProgramsCapability["inspect"];
}): Promise<PlannedReadableCopy> {
  const {
    wiring,
    setting: settingName,
    artifactKey,
    baseName,
    bytes,
    contentHash,
    inspect,
  } = input;
  const words = readableSettingWords(settingName);
  const setting = readableFolderFromState(wiring.stateRoot, settingName);
  if (!setting.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${setting.cause}. ${setting.repair}`,
    };
  if (setting.value.folder === null)
    return {
      kind: "unset",
      note: `To also save a readable copy of each kept ${words.noun}, add "${settingName}": "<the ID of a Drive folder>" to ${setting.value.where}.`,
      messageNote: words.unsetMessage,
    };
  const folder = setting.value.folder;
  const keep = keepInspectFor(wiring.ports.keep, inspect);
  if (!keep.ok) return keep;
  if (keep.port.keepFolder !== undefined && folder === keep.port.keepFolder) {
    const refused = readableFolderIsKeepFolderRefusal(
      settingName,
      setting.value.where,
    );
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${refused.cause}. ${refused.repair}`,
    };
  }
  if (keep.port.lookReadable === undefined)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `This Keep Port does not support readable copies. Remove ${settingName} from settings.json or use the Drive Keep Adapter.`,
    };
  return findFreeReadableName({
    port: keep.port,
    setting: settingName,
    folder,
    baseName,
    day: readableDayOf(artifactKey, wiring.clock),
    md5: md5Of(bytes),
    contentHash,
    artifactKey,
  });
}

export function readablePlanDetails(
  planned: Exclude<PlannedReadableCopy, { readonly ok: false }>,
  fingerprint: string,
): {
  readonly yes: string;
  readonly messageNote: string;
  readonly dataFields:
    | {
        readonly readableCopy: {
          readonly fileName: string;
          readonly folder: string;
          readonly folderName: string;
          readonly shared: boolean;
        };
      }
    | { readonly readableCopyNote: string };
} {
  if (planned.kind === "unset")
    return {
      yes: fingerprint,
      messageNote: planned.messageNote,
      dataFields: { readableCopyNote: planned.note },
    };
  const shared = planned.shared ? " Other people can see this folder." : "";
  return {
    yes: planned.yes,
    messageNote: ` Readable copy: ${planned.fileName} in ${planned.folderName}.${shared}`,
    dataFields: {
      readableCopy: {
        fileName: planned.fileName,
        folder: planned.folder,
        folderName: planned.folderName,
        shared: planned.shared,
      },
    },
  };
}
