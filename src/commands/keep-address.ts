import { artifactKinds } from "../artifact/rules.ts";
import type { ArtifactKey } from "../artifact/rules.ts";
import type { Catalogue } from "../catalogue/catalogue.ts";
import type { KeepAddressAnswer } from "../keep/rules.ts";
import type { KeepPort } from "../shared/ports.ts";
import { messageText } from "./change-ending.ts";

type KeptAddress = { readonly link: string | null; readonly note: string };

async function askForAddress(
  keep: KeepPort,
  target: Parameters<NonNullable<KeepPort["addressOf"]>>[0],
): Promise<KeepAddressAnswer | null> {
  try {
    return (await keep.addressOf?.(target)) ?? null;
  } catch (error) {
    return {
      kind: "not-found",
      cause: messageText(error instanceof Error ? error.message : "no answer"),
      repair: "Look for the copy in your Keep folder.",
    };
  }
}

export async function keptAddressFor(
  catalogue: Catalogue,
  keep: KeepPort,
  key: ArtifactKey,
): Promise<KeptAddress> {
  const read = catalogue.artifact(key);
  if (read.kind !== "found" || read.value.kept === null)
    return { link: null, note: "" };
  const { kept, kind } = read.value;
  const answer = await askForAddress(keep, {
    contentHash: kept.contentHash,
    ...(kept.place === undefined ? {} : { place: kept.place }),
    path: artifactKinds[kind].keepPaths.artifact,
  });
  if (answer === null) return { link: null, note: "" };
  return answer.kind === "found"
    ? { link: answer.link, note: ` Open it: ${answer.link}` }
    : {
        link: null,
        note: ` Its link could not be found: ${answer.cause}. ${answer.repair}`,
      };
}
