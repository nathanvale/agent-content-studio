import { expect, test } from "bun:test";
import { RunKey } from "../src/artifact/rules.ts";
import type { InfographicPlanned } from "../src/commands/infographic-request.ts";
import { infographicYesFor } from "../src/commands/infographic-yes.ts";

const run = RunKey.parse("low-tide");
const planned: InfographicPlanned = {
  ok: true,
  source: {
    name: "tides.md",
    text: "Tides",
    bytes: new TextEncoder().encode("Tides"),
    sha256: "a".repeat(64),
  },
  sourcePath: "/made-up/tides.md",
  keyMessage: "Look for crabs at low tide.",
  focus: null,
  outline: null,
  outlineSha256: null,
  studioPlan: {
    kind: "planned",
    gets: "the note",
    usCents: 7,
    copies: [],
    followed: [],
  },
  given: [],
  draw: () => Promise.resolve({ kind: "drawing" }),
};

function yesFor(studio: string, change: Partial<InfographicPlanned> = {}) {
  if (!run.ok) throw new Error(run.cause);
  const settings = { shape: "tall", detail: "standard", style: null } as const;
  return infographicYesFor(run.value, studio, settings, {
    ...planned,
    ...change,
  });
}

test("the same request gives the same yes, wherever the note is saved", () => {
  expect(yesFor("made-up", { sourcePath: "/moved/tides.md" })).toBe(
    yesFor("made-up"),
  );
});

test("another Studio, another cost, a cost instead of none, and another note name each need a new yes", () => {
  const others = [
    yesFor("another"),
    yesFor("made-up", { studioPlan: { ...planned.studioPlan, usCents: 8 } }),
    yesFor("made-up", { studioPlan: { ...planned.studioPlan, usCents: null } }),
    yesFor("made-up", { source: { ...planned.source, name: "waves.md" } }),
  ];
  expect(new Set([yesFor("made-up"), ...others]).size).toBe(5);
});
