import { createHash } from "node:crypto";
import { artifactKinds } from "../artifact/rules.ts";
import type { ArtifactKind } from "../artifact/rules.ts";
import type { Check, KeepSetupCheck, Fix } from "../doctor/rules.ts";

export type KeepEntry = { readonly path: string; readonly bytes: Uint8Array };

const studioMarks = ["real", "fake"] as const;

export type StudioMark = (typeof studioMarks)[number];

export function studioMarkFrom(raw: unknown): StudioMark | undefined {
  return studioMarks.find((mark) => mark === raw);
}

const realStudios: ReadonlySet<string> = new Set(["openai"]);

export function studioMarkOf(studio: string | null): StudioMark | undefined {
  if (studio === null) return undefined;
  if (realStudios.has(studio)) return "real";
  return studio.startsWith("fake-") ? "fake" : undefined;
}

export type KeepCopy = {
  readonly kind?: ArtifactKind;
  readonly madeBy?: StudioMark;
  readonly name: string;
  readonly contentHash: string;
  readonly files: readonly KeepEntry[];
};

export type KeepCheckEntry = {
  readonly path: string;
  readonly sha256: string;
  readonly md5: string;
};

export type KeepCheckTarget = {
  readonly contentHash: string;
  readonly entries: readonly KeepCheckEntry[];
  readonly place?: string;
};

export type KeepCheckPath = {
  readonly path: string;
  readonly state: "missing" | "changed" | "in-bin";
};

export type KeepCheckAnswer =
  | { readonly kind: "valid"; readonly place: string }
  | {
      readonly kind: "missing";
      readonly place: string | null;
      readonly paths: readonly KeepCheckPath[];
    }
  | {
      readonly kind: "changed";
      readonly place: string;
      readonly paths: readonly KeepCheckPath[];
    }
  | {
      readonly kind: "in-bin";
      readonly place: string;
      readonly paths: readonly KeepCheckPath[];
    }
  | {
      readonly kind: "not-checked";
      readonly scope: "keep" | "copy";
      readonly place: string | null;
      readonly cause: string;
      readonly repair: string;
    };

export type KeepAddressTarget = {
  readonly contentHash: string;
  readonly place?: string;
  readonly path: string;
};

export type KeepAddressAnswer =
  | { readonly kind: "found"; readonly link: string }
  | { readonly kind: "not-found"; readonly cause: string };

export type ReadableFolderSetting = "memes-folder" | "infographics-folder";

export type ReadableLookTarget = {
  readonly folder: string;
  readonly fileName: string;
  readonly md5: string;
  readonly id?: string;
  readonly setting?: ReadableFolderSetting;
};

export type ReadableCopyState =
  | { readonly kind: "free" }
  | { readonly kind: "same"; readonly id: string; readonly link: string }
  | { readonly kind: "taken" };

export type ReadableLookAnswer =
  | {
      readonly kind: "ready";
      readonly folderName: string;
      readonly shared: boolean;
      readonly file: ReadableCopyState;
    }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export type ReadablePutTarget = {
  readonly folder: string;
  readonly fileName: string;
  readonly bytes: Uint8Array;
  readonly md5: string;
  readonly setting?: ReadableFolderSetting;
};

export type ReadablePutAnswer = {
  readonly id: string;
  readonly fileName: string;
  readonly link: string;
};

export type KeepBinTarget = {
  readonly contentHash: string;
  readonly place?: string;
  readonly keepFolder?: string;
};

export type KeepBinAnswer =
  | { readonly kind: "moved"; readonly place: string }
  | { readonly kind: "in-bin"; readonly place: string }
  | { readonly kind: "missing" }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

const encoder = new TextEncoder();

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function md5Of(bytes: Uint8Array): string {
  return createHash("md5").update(bytes).digest("hex");
}

export function keepCheckEntriesOf(copy: KeepCopy): readonly KeepCheckEntry[] {
  return copy.files.map((entry) => ({
    path: entry.path,
    sha256: sha256Of(entry.bytes),
    md5: md5Of(entry.bytes),
  }));
}

export function keepCopyFor(found: {
  readonly kind: ArtifactKind;
  readonly artifact: string;
  readonly bytes: Uint8Array;
  readonly sourceText: string | Uint8Array;
  readonly provenance: unknown;
  readonly extraFiles?: readonly KeepEntry[];
  readonly madeBy?: StudioMark | undefined;
}): KeepCopy {
  const paths = artifactKinds[found.kind].keepPaths;
  const payload: readonly KeepEntry[] = [
    { path: paths.artifact, bytes: found.bytes },
    {
      path: "data/provenance.json",
      bytes: encoder.encode(`${JSON.stringify(found.provenance, null, 2)}\n`),
    },
    {
      path: paths.source,
      bytes:
        typeof found.sourceText === "string"
          ? encoder.encode(found.sourceText)
          : found.sourceText,
    },
    ...(found.extraFiles ?? []),
  ];
  const manifestBytes = encoder.encode(
    payload.map((file) => `${sha256Of(file.bytes)}  ${file.path}\n`).join(""),
  );
  const contentHash = sha256Of(manifestBytes);
  return {
    kind: found.kind,
    ...(found.madeBy === undefined ? {} : { madeBy: found.madeBy }),
    name: `${found.artifact}-${contentHash.slice(0, 12)}`,
    contentHash,
    files: [
      {
        path: "bagit.txt",
        bytes: encoder.encode(
          "BagIt-Version: 1.0\nTag-File-Character-Encoding: UTF-8\n",
        ),
      },
      ...payload,
      { path: "manifest-sha256.txt", bytes: manifestBytes },
    ],
  };
}

export function fakeCopyRefusal(
  copy: Pick<KeepCopy, "kind" | "madeBy">,
): { readonly cause: string; readonly repair: string } | null {
  if (copy.kind !== "infographic" || copy.madeBy === "real") return null;
  return {
    cause:
      copy.madeBy === "fake"
        ? "A pretend Studio made this infographic, so it is not saved to your real Keep folder"
        : "Nothing says a real Studio made this infographic, so it is not saved to your real Keep folder",
    repair: "Make one with a real infographic Studio, then approve that one",
  };
}

type KeepLooks = {
  readonly [I in KeepSetupCheck]: Check["look"];
};

type KeepFixes = { readonly [I in KeepSetupCheck]?: Fix };

export function keepChecks(
  looks: KeepLooks,
  fixes: KeepFixes = {},
): readonly Check[] {
  const checks: readonly (Check & { readonly id: KeepSetupCheck })[] = [
    {
      id: "keep.client.present",
      requires: [],
      look: looks["keep.client.present"],
    },
    {
      id: "keep.account.signed-in",
      requires: ["keep.client.present"],
      settings: ["keep-account"],
      look: looks["keep.account.signed-in"],
    },
    {
      id: "keep.folder.ready",
      requires: ["keep.account.signed-in"],
      look: looks["keep.folder.ready"],
    },
  ];
  return checks.map((check) => {
    const fix = fixes[check.id];
    return fix === undefined ? check : { ...check, fix };
  });
}
