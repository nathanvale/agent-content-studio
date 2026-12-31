import { basename, dirname } from "node:path";
import { RunKey } from "../artifact/rules.ts";
import type { InfographicArtifact } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { sourceLimitBytes } from "../catalogue/source.ts";
import { sha256Of } from "../keep/rules.ts";
import { readBytes } from "../shared/read-bytes.ts";

type NoteState = "same" | "changed" | "missing" | "unreadable";

export function noteStateOf(
  catalogue: Catalogue,
  { key, provenance }: InfographicArtifact,
): NoteState {
  const run = RunKey.parse(key.text.slice("art-".length));
  const found = run.ok ? catalogue.run(run.value) : null;
  if (found?.kind !== "found" || found.value.kind !== "infographic")
    return "unreadable";
  const { path } = found.value.source;
  const read = readBytes(dirname(path), basename(path), sourceLimitBytes);
  if (read.kind === "missing") return "missing";
  if (read.kind !== "read") return "unreadable";
  return sha256Of(read.bytes) === provenance.sourceSha256 ? "same" : "changed";
}

export function noteText(name: string, state: NoteState): string {
  const note = `Your note ${JSON.stringify(name)}`;
  const meanwhile = "The picture shows the note as it was sent.";
  switch (state) {
    case "same":
      return "";
    case "changed":
      return ` ${note} changed after this was made. ${meanwhile}`;
    case "missing":
      return ` ${note} was moved or deleted after this was made. ${meanwhile}`;
    case "unreadable":
      return ` ${note} cannot be read now, so nothing says whether it changed. ${meanwhile}`;
    default: {
      const unhandled: never = state;
      return unhandled;
    }
  }
}
