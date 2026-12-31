import { join } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import { fieldOf, sha256TextOf, unknownFieldOf } from "../pack/rules.ts";
import type { ImageUsage } from "../shared/ports.ts";
import { parseCost } from "./infographic-record.ts";
import {
  createCatalogueBytes,
  jsonBytes,
  readCatalogueBytes,
  readCatalogueJson,
} from "./store.ts";

type SentPicture = {
  readonly image: Uint8Array;
  readonly usage: ImageUsage | null;
};

type Attempt = { readonly run: RunKey; readonly number: number };

type SentPictureName = "picture" | "unusable";

type SentPictureRead =
  | { readonly kind: "missing" }
  | ({ readonly kind: "read" } & SentPicture)
  | { readonly kind: "unreadable"; readonly reason: string };

export function sentPicturePath(
  root: string,
  { run, number }: Attempt,
  name: SentPictureName,
): string {
  return join(root, "sent", `${run.text}.${String(number)}.${name}.png`);
}

function usagePath(root: string, attempt: Attempt, name: SentPictureName) {
  return sentPicturePath(root, attempt, name).replace(/png$/, "json");
}

export async function createSentPicture(
  root: string,
  attempt: Attempt,
  name: SentPictureName,
  { image, usage }: SentPicture,
): Promise<void> {
  await createCatalogueBytes(
    root,
    usagePath(root, attempt, name),
    jsonBytes({ imageSha256: sha256Of(image), usage }),
  );
  await createCatalogueBytes(root, sentPicturePath(root, attempt, name), image);
}

export function sentPictureOf(
  root: string,
  attempt: Attempt,
  name: SentPictureName,
): SentPictureRead {
  const path = sentPicturePath(root, attempt, name);
  const image = readCatalogueBytes(root, path);
  if (image.kind !== "read") return image;
  const about = readCatalogueJson(root, usagePath(root, attempt, name));
  if (about.kind === "unreadable") return about;
  const value = about.kind === "read" ? about.value : undefined;
  const usage = parseCost(fieldOf(value, "usage"));
  return usage !== undefined &&
    sha256TextOf(fieldOf(value, "imageSha256")) === sha256Of(image.bytes) &&
    unknownFieldOf(value, ["imageSha256", "usage"]) === undefined
    ? { kind: "read", image: image.bytes, usage }
    : {
        kind: "unreadable",
        reason: `${path} does not match the record saved beside it`,
      };
}
