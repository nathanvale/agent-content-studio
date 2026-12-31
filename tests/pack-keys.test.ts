import { expect, test } from "bun:test";
import { hasKeyProblem } from "../src/shared/json-keys.ts";
import { parseStrictJson } from "../src/shared/strict-text.ts";
import {
  listFor,
  memePack,
  namesIn,
  privateFolderWith,
  privateLooks,
  privateMeaning,
  raincoatArchetype,
  raincoatPack,
  refusedPlan,
  secretWord,
  writePrivateFile,
} from "./support/private-packs.ts";

const item = JSON.stringify({
  looksLike: privateLooks,
  meaning: privateMeaning,
});
const twiceInPack = JSON.stringify(
  memePack("raincoat-cast", { props: "PROPS" }),
).replace('"PROPS"', `{"${secretWord}":${item},"${secretWord}":${item}}`);
const twiceInArchetype = JSON.stringify(raincoatArchetype).replace(
  '"about"',
  `"about":"${secretWord}","about"`,
);

const plainArchetype = {
  name: "plain-ink",
  version: 1,
  about: "Made-up ink with no cast.",
  packs: ["ink-style@1"],
};

test.each([
  ["Pack raincoat-cast@1", "packs", "raincoat-cast@1.json", twiceInPack],
  [
    "Archetype raincoat-ink@1",
    "archetypes",
    "raincoat-ink@1.json",
    twiceInArchetype,
  ],
] as const)(
  "private %s with the same name used twice is refused, what does not name it still works, and no item is shown",
  async (named, part, file, text) => {
    const folder = privateFolderWith(undefined, {
      "raincoat-ink@1.json": raincoatArchetype,
      "plain-ink@1.json": plainArchetype,
    });
    writePrivateFile(folder, part, file, text);
    const refused = await refusedPlan(folder);
    expect(refused.message).toContain(
      `Private ${named} has two entries with one name in the same place. To keep what was used until now, put the last entry's value where the first entry is, and remove the other. Mend that file in the private folder, then run archetype list to check.`,
    );
    const listed = await listFor(folder);
    expect(namesIn(listed.data, "archetypes")).toContain("plain-ink");
    expect(namesIn(listed.data, "archetypes")).not.toContain("raincoat-ink");
    for (const said of [JSON.stringify(refused), JSON.stringify(listed)])
      for (const hidden of [secretWord, privateLooks, privateMeaning, folder])
        expect(said).not.toContain(hidden);
  },
);

test("one name in two different places of a Pack is fine", async () => {
  const thing = { looksLike: "a made-up thing", meaning: "made up" };
  const folder = privateFolderWith({
    "raincoat-cast@1.json": {
      ...raincoatPack,
      settings: { props: { umbrella: thing }, places: { umbrella: thing } },
    },
  });
  const listed = await listFor(folder);
  expect(namesIn(listed.data, "archetypes")).toContain("raincoat-ink");
});

test("a key used twice is found at any depth and in any spelling, and never in plain text", () => {
  expect(
    [
      '{"a":1,"a":2}',
      '﻿{"x":[{"a":1,"b":{"c":1,"c":2}}]}',
      '{"a":1,"\\u0061":2}',
      '{"a":{"a":1},"b":[{"a":1},{"a":2}]}',
      '{"a":"b","b":"a","c":["a","a"]}',
      '{"a":[],"a":1}',
      '{"a":"{\\"b\\":1,\\"b\\":2}","\\\\":1,"\\"":2}',
    ].map(hasKeyProblem),
  ).toEqual([true, true, true, false, false, true, false]);
});

type Made = { readonly text: string; readonly twice: boolean };

function numbersFrom(seed: number): (below: number) => number {
  let state = seed;
  return (below) => {
    state = (state * 48_271) % 2_147_483_647;
    return state % below;
  };
}

const spellings: readonly (readonly string[])[] = [
  ['"a"', String.raw`"\u0061"`],
  ['""'],
  ['"__proto__"', String.raw`"__\u0070roto__"`],
  [String.raw`"\""`, String.raw`"\u0022"`],
  [String.raw`"\\"`, String.raw`"\u005c"`],
  ['"{,:}[]"'],
  ['"\u2028é"', String.raw`"\u2028\u00e9"`],
];

function madeJson(next: (below: number) => number, depth: number): Made {
  const kind = next(depth === 0 ? 3 : 6);
  if (kind < 3)
    return {
      text: ["-1.5e3", "null", String.raw`"{\"a\":1,\"a\":2}\\"`][kind] ?? "",
      twice: false,
    };
  const parts = Array.from({ length: next(4) }, () =>
    madeJson(next, depth - 1),
  );
  const deeper = parts.some((part) => part.twice);
  if (kind === 3)
    return {
      text: `[${parts.map((part) => part.text).join(" ,")}]`,
      twice: deeper,
    };
  const names = parts.map(() => next(spellings.length));
  const entries = parts.map((part, index) => {
    const ways = spellings[names[index] ?? 0] ?? [];
    return `${ways[next(ways.length)] ?? ""} :\n${part.text}`;
  });
  return {
    text: `{${entries.join(",")}}`,
    twice: deeper || new Set(names).size < names.length,
  };
}

test("made-up JSON of every shape is judged right, with and without a key used twice", () => {
  const next = numbersFrom(20_261_231);
  const made = Array.from({ length: 20_000 }, () => madeJson(next, 4));
  for (const { text } of made) JSON.parse(text);
  expect(made.filter((one) => one.twice).length).toBeGreaterThan(500);
  expect(made.filter((one) => !one.twice).length).toBeGreaterThan(500);
  expect(made.filter((one) => hasKeyProblem(one.text) !== one.twice)).toEqual(
    [],
  );
});

test("the strict reader that saved records use still reads a key used twice", () => {
  expect(
    parseStrictJson(new TextEncoder().encode('{"a":1,"a":2}')),
  ).toMatchObject({ kind: "ok", value: { a: 2 } });
});
