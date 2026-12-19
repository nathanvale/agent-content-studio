import { draftProfile } from "../settings/rules.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import type { CauseRefused } from "./preflight.ts";
import { settingsFor } from "./settings.ts";
import { readSource } from "./source.ts";
import type { Source } from "./source.ts";
import type { Wiring } from "./wiring.ts";

export const sourceFlag = {
  name: "--source",
  aliases: [],
  summary: "The Markdown Source file to make the audio from.",
  required: true,
  repeatable: false,
  value: {
    kind: "string",
    minLength: 1,
    maxLength: 4096,
    choices: null,
    pattern: null,
  },
} as const;

export const timeoutFlag = {
  name: "--timeout",
  aliases: [],
  summary:
    "Seconds to wait for the Studio Job, 0 to 7200 (default 900); a Job still running stays recorded for the next run.",
  required: false,
  repeatable: false,
  value: { kind: "integer", minimum: 0, maximum: 7200 },
} as const;

const defaultTimeoutSeconds = 900;

export function timeoutOf(seconds: number | undefined): number {
  return (seconds ?? defaultTimeoutSeconds) * 1000;
}

type PreviewSource =
  | {
      readonly ok: true;
      readonly source: Source;
      readonly settings: ResolvedSettings;
    }
  | CauseRefused<"DOMAIN_SOURCE_UNREADABLE" | "DOMAIN_PACK_UNREADABLE">;

export function previewSource(
  sourcePath: string,
  wiring: Pick<Wiring, "workingFolder" | "packs">,
): PreviewSource {
  const source = readSource(sourcePath, wiring.workingFolder);
  if (!source.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_SOURCE_UNREADABLE",
      message: `${source.cause}. ${source.repair}`,
    };
  const settings = settingsFor(wiring.packs, draftProfile);
  if (!settings.ok)
    return {
      ok: false,
      causeCode: "DOMAIN_PACK_UNREADABLE",
      message: `${settings.cause}. ${settings.repair}`,
    };
  return { ok: true, source: source.value, settings: settings.value };
}
