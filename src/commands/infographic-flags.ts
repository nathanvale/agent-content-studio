import {
  infographicDetails,
  infographicShapes,
  infographicTextLimit,
} from "../infographic/rules.ts";
import { namedInfographicStudios } from "../shared/ports.ts";
import type {
  InfographicStudioPort,
  Ports,
  ProgramStart,
} from "../shared/ports.ts";
import type { InfographicAsked } from "./infographic-request.ts";
import { infographicStudioPortFor } from "./infographic-studio-wiring.ts";
import { askedByFlag, runText } from "./meme-flags.ts";
import type { CauseRefused } from "./preflight.ts";

const lineText = {
  kind: "string",
  minLength: 1,
  maxLength: infographicTextLimit,
  choices: null,
  pattern: null,
} as const;

const fileText = { ...lineText, maxLength: 4096 } as const;

const outlineOrKeyMessage = {
  kind: "exclusive",
  members: ["--outline", "--key-message"],
} as const;

const one = { aliases: [], required: false, repeatable: false } as const;

const requestFlags = [
  {
    ...one,
    name: "--source",
    summary: "The Markdown note to make the infographic from.",
    required: true,
    value: fileText,
  },
  {
    ...one,
    name: "--key-message",
    summary:
      "The one sentence the infographic must get across. Needed unless --outline is given.",
    value: lineText,
  },
  {
    ...one,
    name: "--outline",
    summary:
      'The Outline file, for a Studio that draws from one: JSON with "keyMessage", "layout" and 1 to 3 "takeaways", each with "words", a "picture" to draw and, if you like, the "lines" of the note it comes from.',
    value: fileText,
  },
  {
    ...one,
    name: "--shape",
    summary: "The shape of the picture (default tall).",
    value: { ...lineText, choices: [...infographicShapes] },
  },
  {
    ...one,
    name: "--detail",
    summary: "How much detail to show (default standard).",
    value: { ...lineText, choices: [...infographicDetails] },
  },
  {
    ...one,
    name: "--style",
    summary: "One of the styles this Studio has.",
    value: lineText,
  },
  {
    ...one,
    name: "--focus",
    summary: "What to dwell on, for a Studio that reads the note itself.",
    value: lineText,
  },
] as const;

const namedStudioFlag = {
  ...one,
  name: "--studio",
  summary:
    "The Studio to use instead of the default. openai draws from an Outline and costs money.",
  value: { ...lineText, choices: [...namedInfographicStudios] },
} as const;

export const infographicPlanFlags = [
  ...requestFlags,
  namedStudioFlag,
  {
    ...one,
    name: "--private-detail",
    summary:
      "A name or contact detail you found in what would be sent (repeatable). It is shown in the Plan and never sent.",
    repeatable: true,
    value: lineText,
  },
  {
    ...one,
    name: "--no-private-details",
    summary: "You looked for names and contact details and found none.",
    value: null,
  },
] as const;

export const infographicMakeFlags = [
  ...requestFlags,
  namedStudioFlag,
  {
    ...one,
    name: "--run",
    summary: "The Run key that infographic make plan gave.",
    required: true,
    value: runText,
  },
  {
    ...one,
    name: "--yes",
    summary: "The yes that infographic make plan gave for this exact request.",
    required: true,
    value: { ...lineText, minLength: 64, maxLength: 64 },
  },
  askedByFlag,
] as const;

export const infographicMakeConstraints = [outlineOrKeyMessage] as const;

type RequestInput = {
  readonly "--source": string;
  readonly "--key-message"?: string | undefined;
  readonly "--outline"?: string | undefined;
  readonly "--shape"?: string | undefined;
  readonly "--detail"?: string | undefined;
  readonly "--style"?: string | undefined;
  readonly "--focus"?: string | undefined;
};

export function infographicAskedFrom(input: RequestInput): InfographicAsked {
  return {
    sourcePath: input["--source"],
    keyMessage: input["--key-message"],
    outlinePath: input["--outline"],
    focus: input["--focus"],
    settings: {
      shape:
        infographicShapes.find((shape) => shape === input["--shape"]) ?? "tall",
      detail:
        infographicDetails.find((detail) => detail === input["--detail"]) ??
        "standard",
      style: input["--style"] ?? null,
    },
  };
}

export function infographicStudioFor(
  ports: Ports,
  named: string | undefined,
  inspect?: ProgramStart,
):
  | { readonly ok: true; readonly port: InfographicStudioPort }
  | CauseRefused<"DOMAIN_ADAPTER_MISSING"> {
  const studio = namedInfographicStudios.find((name) => name === named);
  return infographicStudioPortFor(
    studio === undefined
      ? ports.infographicStudio
      : ports.namedInfographicStudios[studio],
    inspect,
  );
}

export const infographicPlanConstraints = [
  {
    kind: "exclusive",
    members: ["--no-private-details", "--private-detail"],
  },
  outlineOrKeyMessage,
] as const;
