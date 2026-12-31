import { artifactIn } from "../catalogue/catalogue.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import { infographicEndingText } from "./infographic-ending.ts";

type PromoteWords = {
  readonly refused: (message: string) => string;
};

export function promoteWords(
  catalogue: Catalogue,
  artifact: string,
): PromoteWords {
  const found = artifactIn(catalogue, artifact);
  if (!found.ok || found.artifact.kind !== "infographic")
    return { refused: (message) => message };
  const { key, stage, provenance } = found.artifact;
  const about = {
    name: provenance.keyMessage,
    picture: catalogue.imagePath(key, stage),
    studio: provenance.studio,
  };
  return {
    refused: (message) =>
      infographicEndingText(about, { kind: "not-kept", message }),
  };
}
