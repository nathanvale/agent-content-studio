import { expect, test } from "bun:test";
import { hasKeyProblem } from "../src/shared/json-keys.ts";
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
      `Private ${named} uses the same name twice in one place`,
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
      '{"a":"{\\"b\\":1,\\"b\\":2}","\\\\":1,"\\"":2}',
    ].map(hasKeyProblem),
  ).toEqual([true, true, true, false, false, false]);
});
