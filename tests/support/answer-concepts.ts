import { madeUpConcept } from "./meme.ts";

export function topperConcept(
  original: string,
  why: string | null = "Shorter and punchier.",
) {
  return {
    ...madeUpConcept,
    ...(why === null ? {} : { why }),
    answers: { with: "topper", original },
  };
}

export function coverConcept(original: string) {
  return {
    ...madeUpConcept,
    answers: { with: "cover", original },
  };
}
