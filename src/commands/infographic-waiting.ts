import type { ArtifactRecord } from "../catalogue/artifact-record.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { infographicEndingText } from "./infographic-ending.ts";
import { noteStateOf, noteText } from "./infographic-note.ts";

type InfographicRow = {
  readonly artifact: string;
  readonly keyMessage: string;
  readonly picture: string;
  readonly note: ReturnType<typeof noteStateOf>;
  readonly isWaiting: boolean;
  readonly text: string;
};

export function infographicRows(
  catalogue: Catalogue,
  artifacts: readonly ArtifactRecord[],
): readonly InfographicRow[] {
  const infographics = artifacts.filter(
    (artifact) => artifact.kind === "infographic",
  );
  return infographics.map((artifact) => {
    const { key, stage, provenance } = artifact;
    const { keyMessage, studio, sourceName, madeAt } = provenance;
    const note = noteStateOf(catalogue, artifact);
    const picture = catalogue.imagePath(key, stage);
    const isWaiting = stage === "preview";
    const isShared = infographics.some(
      (other) =>
        other !== artifact && other.provenance.keyMessage === keyMessage,
    );
    const made = isShared
      ? ` It was made at ${madeAt.slice(0, 16).replace("T", " ")} UTC.`
      : "";
    const ending = infographicEndingText(
      { name: keyMessage, picture, studio },
      isWaiting
        ? { kind: "preview", artifact: key.text }
        : { kind: "kept", note: "" },
    );
    return {
      artifact: key.text,
      keyMessage,
      picture,
      note,
      isWaiting,
      text: `${ending}${made}${noteText(sourceName, note)}`,
    };
  });
}

export function infographicWaitingText(
  rows: readonly InfographicRow[],
): string {
  const waiting = rows.filter(({ isWaiting }) => isWaiting);
  return waiting.map(({ text }) => ` ${text}`).join("");
}
