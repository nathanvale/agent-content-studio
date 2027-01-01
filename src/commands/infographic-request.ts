import { resolve } from "node:path";
import type { RunKey } from "../artifact/rules.ts";
import { readOutline, readSource } from "../catalogue/source.ts";
import type { Source } from "../catalogue/source.ts";
import {
  infographicTextLimit,
  keyMessageFrom,
  outlineRequestOf,
} from "../infographic/rules.ts";
import type {
  InfographicStudioPlan,
  InfographicSettings,
  InfographicSettingName,
  Outline,
} from "../infographic/rules.ts";
import { plainTextOf } from "../pack/rules.ts";
import type {
  ImageYes,
  InfographicAnswer,
  InfographicStudioPort,
  NoteInfographicStudio,
  OutlineInfographicStudio,
  ProgramStart,
} from "../shared/ports.ts";
import type { CauseRefused } from "./preflight.ts";

export type InfographicAsked = {
  readonly sourcePath: string;
  readonly keyMessage: string | undefined;
  readonly outlinePath: string | undefined;
  readonly focus: string | undefined;
  readonly settings: InfographicSettings;
};

export type RequestCause =
  | "DOMAIN_INFOGRAPHIC_REFUSED"
  | "DOMAIN_KEY_MESSAGE_MISSING"
  | "DOMAIN_OUTLINE_INVALID"
  | "DOMAIN_SOURCE_UNREADABLE";

export type InfographicPlanned = {
  readonly ok: true;
  readonly source: Source;
  readonly keyMessage: string;
  readonly focus: string | null;
  readonly sourcePath: string;
  readonly outline: Outline | null;
  readonly outlineSha256: string | null;
  readonly draw: (
    run: RunKey,
    yes: ImageYes,
    signal: AbortSignal,
    start?: ProgramStart,
  ) => Promise<InfographicAnswer>;
  readonly studioPlan: Extract<
    InfographicStudioPlan,
    { readonly kind: "planned" }
  >;
  readonly given: readonly InfographicSettingName[];
};

type Planned = InfographicPlanned | CauseRefused<RequestCause>;

function refuse(causeCode: RequestCause, message: string) {
  return { ok: false, causeCode, message } as const;
}

function withStudioPlan(
  studioPlan: InfographicStudioPlan,
  rest: Omit<InfographicPlanned, "ok" | "studioPlan" | "sourcePath">,
  sourcePath: string,
): Planned {
  return studioPlan.kind === "planned"
    ? { ok: true, ...rest, sourcePath, studioPlan }
    : refuse(
        "DOMAIN_INFOGRAPHIC_REFUSED",
        `${studioPlan.cause}. ${studioPlan.repair}`,
      );
}

function noteStudioPlan(
  port: NoteInfographicStudio,
  asked: InfographicAsked,
  folder: string,
  source: Source,
  given: readonly InfographicSettingName[],
): Planned {
  if (asked.outlinePath !== undefined)
    return refuse(
      "DOMAIN_INFOGRAPHIC_REFUSED",
      `${port.studio} reads the note itself and takes no Outline. Leave out --outline and pass --key-message.`,
    );
  const keyMessage = keyMessageFrom(asked.keyMessage);
  if (keyMessage === undefined)
    return refuse(
      "DOMAIN_KEY_MESSAGE_MISSING",
      `There is no key message for ${source.name}. Pass --key-message with the one sentence the infographic must get across, on one line.`,
    );
  const focus =
    asked.focus === undefined
      ? null
      : plainTextOf(asked.focus, infographicTextLimit);
  if (focus === undefined)
    return refuse(
      "DOMAIN_INFOGRAPHIC_REFUSED",
      `--focus is not one line of 1 to ${String(infographicTextLimit)} characters. Shorten it, or leave it out.`,
    );
  const request = {
    ...asked.settings,
    source: { name: source.name, text: source.text },
    keyMessage,
    focus,
  };
  return withStudioPlan(
    port.plan(request),
    {
      source,
      keyMessage,
      focus,
      outline: null,
      outlineSha256: null,
      draw: (run, yes, signal, start) =>
        port.draw(run, request, yes, signal, start),
      given: focus === null ? given : [...given, "focus"],
    },
    resolve(folder, asked.sourcePath),
  );
}

function outlineStudioPlan(
  port: OutlineInfographicStudio,
  asked: InfographicAsked,
  folder: string,
  source: Source,
  given: readonly InfographicSettingName[],
): Planned {
  if (asked.outlinePath === undefined)
    return refuse(
      "DOMAIN_INFOGRAPHIC_REFUSED",
      `${port.studio} draws from an Outline and never receives the note. Write an Outline of ${source.name} and pass it with --outline; its key message replaces --key-message.`,
    );
  if (asked.focus !== undefined)
    return refuse(
      "DOMAIN_INFOGRAPHIC_REFUSED",
      `${port.studio} draws from an Outline and takes no --focus. Leave it out, and put what matters most in the Outline.`,
    );
  const read = readOutline(asked.outlinePath, folder, source.text);
  if (!read.ok)
    return refuse("DOMAIN_OUTLINE_INVALID", `${read.cause}. ${read.repair}`);
  const { outline, sha256: outlineSha256 } = read.value;
  const request = outlineRequestOf(asked.settings, outline);
  return withStudioPlan(
    port.plan(request),
    {
      source,
      keyMessage: outline.keyMessage,
      focus: null,
      outline,
      outlineSha256,
      draw: (run, yes, signal, start) =>
        port.draw(run, request, yes, signal, start),
      given: [...given, "layout"],
    },
    resolve(folder, asked.sourcePath),
  );
}

export function planInfographic(
  port: InfographicStudioPort,
  asked: InfographicAsked,
  folder: string,
): Planned {
  const read = readSource(asked.sourcePath, folder);
  if (!read.ok)
    return refuse("DOMAIN_SOURCE_UNREADABLE", `${read.cause}. ${read.repair}`);
  const { style } = asked.settings;
  if (style !== null && !port.styles.includes(style))
    return refuse(
      "DOMAIN_INFOGRAPHIC_REFUSED",
      port.styles.length === 0
        ? `${port.studio} has no styles to choose from. Leave out --style.`
        : `${port.studio} has no style ${JSON.stringify(style)}. Pass one of ${port.styles.join(", ")}, or leave out --style.`,
    );
  const given: readonly InfographicSettingName[] =
    style === null ? ["shape", "detail"] : ["shape", "detail", "style"];
  switch (port.takes) {
    case "note":
      return noteStudioPlan(port, asked, folder, read.value, given);
    case "outline":
      return outlineStudioPlan(port, asked, folder, read.value, given);
    default: {
      const unhandled: never = port;
      return unhandled;
    }
  }
}
