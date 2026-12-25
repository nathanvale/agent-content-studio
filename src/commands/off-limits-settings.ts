import { join } from "node:path";
import { parseStateOffLimits } from "../off-limits/rules.ts";
import type { OffLimitsState } from "../off-limits/rules.ts";
import { fieldOf } from "../pack/rules.ts";
import { settingsOf } from "../setup/rules.ts";
import { readSettingsLayer } from "./keep-settings.ts";

export function readStateOffLimits(stateRoot: string): OffLimitsState {
  const where = join(stateRoot, "settings.json");
  const layer = readSettingsLayer(stateRoot);
  switch (layer.kind) {
    case "unopened":
    case "locked":
      return {
        kind: "not-checked",
        path: where,
        reason: `the user Settings file cannot be read (${layer.code})`,
      };
    case "refused":
      return {
        kind: "not-checked",
        path: where,
        reason: `the user Settings file cannot be read (${layer.reason})`,
      };
    case "unreadable":
      return {
        kind: "not-checked",
        path: where,
        reason: "the user Settings file is not UTF-8 JSON",
      };
    case "read": {
      if (layer.value === undefined) return { kind: "not-set" };
      const settings = settingsOf(layer.value);
      if (settings === undefined)
        return {
          kind: "not-checked",
          path: where,
          reason: "the user Settings file is not a JSON object",
        };
      return parseStateOffLimits(fieldOf(settings, "off-limits"), where);
    }
    default: {
      const unhandled: never = layer;
      return unhandled;
    }
  }
}
