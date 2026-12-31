import type { RunKey } from "../artifact/rules.ts";
import type { InfographicSettings } from "../infographic/rules.ts";
import { sha256Of } from "../keep/rules.ts";
import type { InfographicPlanned } from "./infographic-request.ts";

export function infographicYesFor(
  run: RunKey,
  studio: string,
  settings: InfographicSettings,
  planned: InfographicPlanned,
): string {
  const { studioPlan, focus, keyMessage, source, outlineSha256 } = planned;
  const { shape, detail, style } = settings;
  const shown = {
    run: run.text,
    studio,
    usCents: studioPlan.usCents,
    settings: { shape, detail, style, focus },
    keyMessage,
    source: { name: source.name, sha256: source.sha256 },
    outlineSha256,
  };
  return sha256Of(new TextEncoder().encode(JSON.stringify(shown)));
}
