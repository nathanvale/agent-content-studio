import type { ActiveRunRecord } from "../catalogue/run-record.ts";
import type {
  ImageStudioPort,
  Ports,
  RecordedImageStudio,
} from "../shared/ports.ts";
import { runMatchesStudio } from "./meme-state.ts";
import { adapterFor } from "./preflight.ts";
import type { CauseRefused } from "./preflight.ts";

type ImageStudioAdapter = ReturnType<typeof adapterFor<ImageStudioPort>>;

export function imageStudioAdapterOf(
  adapter: Ports["imageStudio"],
): ImageStudioAdapter {
  return adapterFor(adapter, "image Studio");
}

export function keepImageStudioAdapter(
  adapter: Ports["imageStudio"],
): () => ImageStudioAdapter {
  let cached: ImageStudioAdapter | undefined;
  return () => {
    cached ??= imageStudioAdapterOf(adapter);
    return cached;
  };
}

function otherStudioMessage(record: ActiveRunRecord, suffix?: string): string {
  const end = suffix === undefined ? "." : `, ${suffix}.`;
  return record.imageStudio.kind === "hand-in"
    ? `Run ${record.run.text} is for a handed-in picture, not the wired image Studio${end}`
    : `Run ${record.run.text} is for image Studio ${record.imageStudio.studio}, not the wired Adapter${end}`;
}

export function studioForRecord(
  wired: ImageStudioAdapter,
  recorded: readonly RecordedImageStudio[],
  record: ActiveRunRecord,
  suffix?: string,
):
  | { readonly ok: true; readonly studio: RecordedImageStudio }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING" | "DOMAIN_RUN_USED"> {
  if (wired.ok && runMatchesStudio(record, wired.port))
    return { ok: true, studio: wired.port };
  const matched = recorded.find((candidate) =>
    runMatchesStudio(record, candidate),
  );
  if (matched !== undefined) return { ok: true, studio: matched };
  if (!wired.ok) return wired;
  return {
    ok: false,
    causeCode: "DOMAIN_RUN_USED",
    message: otherStudioMessage(record, suffix),
  };
}

export function handedInFolderOf(
  wired: ImageStudioAdapter,
  recorded: readonly RecordedImageStudio[],
): string | null {
  if (wired.ok && wired.port.capabilities.kind === "hand-in")
    return wired.port.capabilities.folder;
  for (const candidate of recorded) {
    if (candidate.capabilities.kind === "hand-in")
      return candidate.capabilities.folder;
  }
  return null;
}
