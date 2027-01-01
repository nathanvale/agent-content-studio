import type { Outline } from "./rules.ts";

type Compared =
  | { readonly kind: "outline"; readonly outline: Outline }
  | { readonly kind: "note"; readonly name: string; readonly text: string };

const instructions = [
  "Give this to an agent that did not write the Outline or ask for the picture.",
  "Look at the picture, then compare it with compareWith and with nothing else.",
  "List contradictions first: anything the picture says that compareWith says differently.",
  "Then list garbled words, then anything in the picture that is not found in compareWith, then a missing main point.",
  "Be strict on numbers, names and dates: each one must match exactly.",
  "Show the three worst, and the rest only when asked.",
  "Say what was checked and what was not. Never say the picture is correct.",
  "Then write the written description: what the picture shows, in a few sentences on one line.",
] as const;

export function checkBriefFor(given: {
  readonly keyMessage: string;
  readonly picture: string;
  readonly outline: Outline | null;
  readonly note: { readonly name: string; readonly text: string };
}): {
  readonly keyMessage: string;
  readonly picture: string;
  readonly compareWith: Compared;
  readonly instructions: readonly string[];
} {
  const { keyMessage, picture, outline, note } = given;
  return {
    keyMessage,
    picture,
    compareWith:
      outline === null
        ? { kind: "note", ...note }
        : { kind: "outline", outline },
    instructions,
  };
}
