import type { ProgramsCapability } from "agent-cli-kernel";
import type { MemeImageRecord } from "../catalogue/artifact-record.ts";
import type { Concept } from "../concept/rules.ts";
import { md5Of } from "../keep/rules.ts";
import {
  readableBaseNameOf,
  readableCandidateNames,
  readableDayOf,
  readableVersionLimit,
  readableYesSha256,
} from "../keep/readable/rules.ts";
import { memesFolderIsKeepFolderRefusal } from "../settings/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { memesFolderFromState } from "./keep-settings.ts";
import { keepInspectFor, stepResult } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";
import type { Wiring } from "./wiring.ts";

type PlannedReadableCopy =
  | {
      readonly kind: "unset";
      readonly note: string;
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

async function findFreeReadableName(input: {
  readonly port: KeepPort;
  readonly folder: string;
  readonly baseName: string;
  readonly day: string;
  readonly md5: string;
  readonly contentHash: string;
  readonly artifactKey: string;
}): Promise<PlannedReadableCopy> {
  const { port, folder, baseName, day, md5, contentHash, artifactKey } = input;
  const candidates = readableCandidateNames(baseName, day);
  let lastFolderName = folder;
  for (const fileName of candidates) {
    const looked = await stepResult(() =>
      port.lookReadable !== undefined
        ? port.lookReadable({ folder, fileName, md5 })
        : Promise.resolve({
            kind: "refused" as const,
            cause: "This Keep Port does not support readable copies",
            repair:
              "Remove memes-folder from settings.json or use the Drive Keep Adapter.",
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
    message: `All ${String(readableVersionLimit)} readable copy names from ${first} to ${last} are already taken in ${lastFolderName}. Give the Concept a different name, or rename an older copy in Drive, then run artifact promote plan ${artifactKey} again.`,
  };
}

export async function planMemeReadableCopy(input: {
  readonly wiring: Wiring;
  readonly preview: MemeImageRecord;
  readonly concept: Concept;
  readonly bytes: Uint8Array;
  readonly contentHash: string;
  readonly inspect: ProgramsCapability["inspect"];
}): Promise<PlannedReadableCopy> {
  const { wiring, preview, concept, bytes, contentHash, inspect } = input;
  const setting = memesFolderFromState(wiring.stateRoot);
  if (!setting.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_KEEP_REFUSED",
      message: `${setting.cause}. ${setting.repair}`,
    };
  if (setting.value.folder === null)
    return {
      kind: "unset",
      note: `To also save a readable copy of each kept meme, add "memes-folder": "<the ID of a Drive folder>" to ${setting.value.where}.`,
    };
  const folder = setting.value.folder;
  const keep = keepInspectFor(wiring.ports.keep, inspect);
  if (!keep.ok) return keep;
  if (keep.port.keepFolder !== undefined && folder === keep.port.keepFolder) {
    const refused = memesFolderIsKeepFolderRefusal(setting.value.where);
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
      message:
        "This Keep Port does not support readable copies. Remove memes-folder from settings.json or use the Drive Keep Adapter.",
    };
  return findFreeReadableName({
    port: keep.port,
    folder,
    baseName: readableBaseNameOf(concept),
    day: readableDayOf(preview.key.text, wiring.clock),
    md5: md5Of(bytes),
    contentHash,
    artifactKey: preview.key.text,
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
      messageNote: "",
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
