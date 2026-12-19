import type { ArtifactKey } from "../artifact/rules.ts";
import type { KeepEntry, KeepBag } from "../shared/ports.ts";
import type { Provenance } from "./catalogue.ts";
import { sha256Of } from "./source.ts";

const encoder = new TextEncoder();

export function keepBagFor(found: {
  readonly id: ArtifactKey;
  readonly audio: Uint8Array;
  readonly sourceText: string;
  readonly provenance: Provenance;
}): KeepBag {
  const payload: readonly KeepEntry[] = [
    { path: "data/audio.m4a", bytes: found.audio },
    {
      path: "data/provenance.json",
      bytes: encoder.encode(`${JSON.stringify(found.provenance, null, 2)}\n`),
    },
    { path: "data/source.md", bytes: encoder.encode(found.sourceText) },
  ];
  const manifest = payload
    .map((file) => `${sha256Of(file.bytes)}  ${file.path}\n`)
    .join("");
  const manifestBytes = encoder.encode(manifest);
  const contentHash = sha256Of(manifestBytes);
  return {
    name: `${found.id.text}-${contentHash.slice(0, 12)}`,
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
