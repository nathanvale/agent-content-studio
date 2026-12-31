import { fieldOf, plainTextOf, unknownFieldOf } from "../pack/rules.ts";
import type { Parsed, Refused } from "../pack/rules.ts";
import type { RequestContent } from "../concept/rules.ts";

export const infographicShapes = ["tall", "wide"] as const;
export const infographicDetails = ["concise", "standard", "detailed"] as const;

type InfographicShape = (typeof infographicShapes)[number];
type InfographicDetail = (typeof infographicDetails)[number];

export type InfographicSettings = {
  readonly shape: InfographicShape;
  readonly detail: InfographicDetail;
  readonly style: string | null;
};

type Takeaway = {
  readonly words: string;
  readonly picture: string;
};

type OutlineTakeaway = Takeaway & { readonly lines: readonly number[] };

export type Outline = {
  readonly keyMessage: string;
  readonly takeaways: readonly [OutlineTakeaway, ...OutlineTakeaway[]];
  readonly layout: string;
};

const settingFields = ["shape", "detail", "style", "focus"];

export function infographicSettingsFrom(
  raw: unknown,
): (InfographicSettings & { readonly focus: string | null }) | undefined {
  const shape = infographicShapes.find(
    (item) => item === fieldOf(raw, "shape"),
  );
  const detail = infographicDetails.find(
    (item) => item === fieldOf(raw, "detail"),
  );
  const rawStyle = fieldOf(raw, "style");
  const rawFocus = fieldOf(raw, "focus");
  const style =
    rawStyle === null ? null : plainTextOf(rawStyle, infographicTextLimit);
  const focus =
    rawFocus === null ? null : plainTextOf(rawFocus, infographicTextLimit);
  return shape === undefined ||
    detail === undefined ||
    style === undefined ||
    focus === undefined ||
    unknownFieldOf(raw, settingFields) !== undefined
    ? undefined
    : { shape, detail, style, focus };
}

export type NoteRequest = InfographicSettings & {
  readonly source: { readonly name: string; readonly text: string };
  readonly keyMessage: string;
  readonly focus: string | null;
};

export type OutlineRequest = InfographicSettings & {
  readonly keyMessage: string;
  readonly takeaways: readonly [Takeaway, ...Takeaway[]];
  readonly layout: string;
};

export type InfographicSettingName =
  | "shape"
  | "detail"
  | "style"
  | "focus"
  | "layout";

export type InfographicStudioPlan =
  | {
      readonly kind: "planned";
      readonly gets: string;
      readonly usCents: number | null;
      readonly copies: readonly {
        readonly what: string;
        readonly deleteAt: string | null;
      }[];
      readonly followed: readonly InfographicSettingName[];
      readonly sends?: RequestContent;
      readonly instructions?: readonly string[];
    }
  | {
      readonly kind: "refused";
      readonly cause: string;
      readonly repair: string;
    };

export const infographicTextLimit = 300;
const takeawayLimit = 3;
const takeawayWordLimit = 15;
const outlineFields = ["keyMessage", "takeaways", "layout"];
const takeawayFields = ["words", "picture", "lines"];
const oneLine = `one line of 1 to ${String(infographicTextLimit)} characters`;

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export const descriptionLimit = 2000;

export function writtenDescriptionFrom(raw: unknown): string | undefined {
  return plainTextOf(raw, descriptionLimit);
}

export function keyMessageFrom(raw: unknown): string | undefined {
  return plainTextOf(raw, infographicTextLimit);
}

function sourceLineProblem(
  raw: unknown,
  noteLines: readonly string[] | null,
): Parsed<readonly number[]> {
  const repair = `Give "lines" as a list of line numbers in the note, counted from 1, or leave it out.`;
  if (raw === undefined) return { ok: true, value: [] };
  if (!Array.isArray(raw)) return refuse(`"lines" is not a list`, repair);
  const lines: number[] = [];
  for (const line of raw) {
    if (typeof line !== "number" || !Number.isSafeInteger(line) || line < 1)
      return refuse(
        `"lines" holds something that is not a line number`,
        repair,
      );
    if (noteLines === null) {
      lines.push(line);
      continue;
    }
    const text = noteLines[line - 1];
    if (text === undefined)
      return refuse(
        `it names line ${String(line)}, but the note has ${String(noteLines.length)} lines`,
        repair,
      );
    if (text.trim() === "")
      return refuse(
        `it names line ${String(line)}, which is empty in the note`,
        "Name the line of the note that holds this point.",
      );
    lines.push(line);
  }
  return { ok: true, value: lines };
}

function parseTakeaway(
  raw: unknown,
  noteLines: readonly string[] | null,
): Parsed<OutlineTakeaway> {
  const unknown = unknownFieldOf(raw, takeawayFields);
  if (unknown !== undefined)
    return refuse(
      `it has the field ${JSON.stringify(unknown)}, which a takeaway does not have`,
      `Give each takeaway only ${takeawayFields.join(", ")}.`,
    );
  const words = plainTextOf(fieldOf(raw, "words"), infographicTextLimit);
  if (words === undefined)
    return refuse("it has no words", `Give it "words": ${oneLine}.`);
  const count = words.trim().split(/\s+/u).length;
  if (count >= takeawayWordLimit)
    return refuse(
      `it has ${String(count)} words`,
      `Shorten it to at most ${String(takeawayWordLimit - 1)} words.`,
    );
  const picture = plainTextOf(fieldOf(raw, "picture"), infographicTextLimit);
  if (picture === undefined)
    return refuse(
      "it has no picture described",
      `Give it "picture", what to draw for it: ${oneLine}.`,
    );
  const lines = sourceLineProblem(fieldOf(raw, "lines"), noteLines);
  return lines.ok
    ? { ok: true, value: { words, picture, lines: lines.value } }
    : lines;
}

function noteLinesOf(noteText: string): readonly string[] {
  const lines = noteText.split(/\r\n|\r|\n/u);
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

type NoteLine = { readonly line: number; readonly text: string };

export function takeawaysWithNoteWords(
  outline: Outline,
  noteText: string,
): readonly (Takeaway & { readonly noteWords: readonly NoteLine[] })[] {
  const noteLines = noteLinesOf(noteText);
  return outline.takeaways.map(({ words, picture, lines }) => ({
    words,
    picture,
    noteWords: lines.map((line) => ({
      line,
      text: (noteLines[line - 1] ?? "").trim(),
    })),
  }));
}

export function parseSavedOutline(raw: unknown): Outline | undefined {
  const parsed = outlineFor(raw, null);
  return parsed.ok ? parsed.value : undefined;
}

export function parseOutline(raw: unknown, noteText: string): Parsed<Outline> {
  return outlineFor(raw, noteLinesOf(noteText));
}

function outlineFor(
  raw: unknown,
  noteLines: readonly string[] | null,
): Parsed<Outline> {
  const unknown = unknownFieldOf(raw, outlineFields);
  if (unknown !== undefined)
    return refuse(
      `The Outline has the field ${JSON.stringify(unknown)}, which an Outline does not have`,
      `Write one JSON object with only ${outlineFields.join(", ")}.`,
    );
  const keyMessage = keyMessageFrom(fieldOf(raw, "keyMessage"));
  if (keyMessage === undefined)
    return refuse(
      "The Outline has no key message",
      `Give it "keyMessage": ${oneLine}.`,
    );
  const layout = plainTextOf(fieldOf(raw, "layout"), infographicTextLimit);
  if (layout === undefined)
    return refuse("The Outline has no layout", `Give it "layout": ${oneLine}.`);
  const given: unknown = fieldOf(raw, "takeaways");
  if (!Array.isArray(given) || given.length === 0)
    return refuse(
      "The Outline has no takeaways",
      `Give it "takeaways": a list of 1 to ${String(takeawayLimit)}.`,
    );
  if (given.length > takeawayLimit)
    return refuse(
      `The Outline has ${String(given.length)} takeaways`,
      `Keep the ${String(takeawayLimit)} that matter most.`,
    );
  const takeaways: OutlineTakeaway[] = [];
  for (const [at, item] of given.entries()) {
    const takeaway = parseTakeaway(item, noteLines);
    if (!takeaway.ok)
      return refuse(
        `Takeaway ${String(at + 1)} of the Outline cannot be used: ${takeaway.cause}`,
        takeaway.repair,
      );
    takeaways.push(takeaway.value);
  }
  const [first, ...rest] = takeaways;
  return first === undefined
    ? refuse("The Outline has no takeaways", "Give it at least one.")
    : {
        ok: true,
        value: { keyMessage, takeaways: [first, ...rest], layout },
      };
}

function withoutLines({ words, picture }: OutlineTakeaway): Takeaway {
  return { words, picture };
}

export function outlineRequestOf(
  settings: InfographicSettings,
  outline: Outline,
): OutlineRequest {
  const [first, ...rest] = outline.takeaways;
  return {
    ...settings,
    keyMessage: outline.keyMessage,
    takeaways: [withoutLines(first), ...rest.map(withoutLines)],
    layout: outline.layout,
  };
}
