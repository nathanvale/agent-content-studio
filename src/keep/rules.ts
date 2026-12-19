import { createHash } from "node:crypto";

type KeepEntry = { readonly path: string; readonly bytes: Uint8Array };

export type KeepCopy = {
  readonly name: string;
  readonly contentHash: string;
  readonly files: readonly KeepEntry[];
};

const encoder = new TextEncoder();

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function keepCopyFor(found: {
  readonly artifact: string;
  readonly audio: Uint8Array;
  readonly sourceText: string;
  readonly provenance: unknown;
}): KeepCopy {
  const payload: readonly KeepEntry[] = [
    { path: "data/audio.m4a", bytes: found.audio },
    {
      path: "data/provenance.json",
      bytes: encoder.encode(`${JSON.stringify(found.provenance, null, 2)}\n`),
    },
    { path: "data/source.md", bytes: encoder.encode(found.sourceText) },
  ];
  const manifestBytes = encoder.encode(
    payload.map((file) => `${sha256Of(file.bytes)}  ${file.path}\n`).join(""),
  );
  const contentHash = sha256Of(manifestBytes);
  return {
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
