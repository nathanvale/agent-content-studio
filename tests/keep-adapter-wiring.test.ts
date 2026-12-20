import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { parseStrictJson } from "../src/catalogue/strict-text.ts";
import { keepFor } from "../src/commands/preflight.ts";
import { keepCopyFor } from "../src/keep/rules.ts";
import {
  resolveKeepAccount,
  resolveKeepSetting,
} from "../src/settings/rules.ts";
import type { KeepPort, Ports } from "../src/shared/ports.ts";
import { FakeKeep } from "./support/fakes/keep.ts";
import { keepFolder } from "./support/fakes/drive.ts";
import { makePreview, skeleton } from "./support/skeleton.ts";
import { testFolder } from "./support/test-folder.ts";

const madeUpAccount = "made-up@example.com";
const bothSettings = JSON.stringify({
  "keep-folder": keepFolder,
  "keep-account": madeUpAccount,
});

function readUserLayerSettings(stateRoot: string) {
  const where = join(stateRoot, "settings.json");
  const raw = existsSync(where)
    ? parseStrictJson(readFileSync(where))
    : ({ kind: "ok", value: undefined } as const);
  if (raw.kind !== "ok") {
    const unreadable = {
      ok: false,
      cause: `The user Layer at ${where} is not UTF-8 JSON (${raw.cause.message})`,
      repair: `Rewrite ${where} as a JSON object, then run this command again.`,
    } as const;
    return [unreadable, unreadable] as const;
  }
  return [
    resolveKeepSetting(raw.value, where),
    resolveKeepAccount(raw.value, where),
  ] as const;
}

type RecordedClient = {
  readonly keep: FakeKeep;
  readonly received: { folder?: string; account?: string };
  readonly makeArgCounts: number[];
  readonly readyCalls: number;
};

function fakeClientKeepAdapter(stateRoot: string): {
  readonly adapter: Ports["keep"];
  readonly state: RecordedClient;
} {
  const keep = new FakeKeep();
  const received: { folder?: string; account?: string } = {};
  const makeArgCounts: number[] = [];
  const state = { keep, received, makeArgCounts, readyCalls: 0 };
  const settings = () => readUserLayerSettings(stateRoot);
  const adapter: Ports["keep"] = {
    kind: "client",
    module: "fake-client",
    settings,
    make(...args: readonly unknown[]) {
      makeArgCounts.push(args.length);
      const [folder, account] = settings();
      if (!folder.ok) return folder;
      if (!account.ok) return account;
      received.folder = folder.value.value;
      received.account = account.value.value;
      const port: KeepPort = {
        capabilities: keep.capabilities,
        ready: () => {
          state.readyCalls += 1;
          return keep.ready();
        },
        put: (copy) => keep.put(copy),
        find: (contentHash) => keep.find(contentHash),
      };
      return { ok: true, value: port };
    },
  };
  return { adapter, state };
}

describe("per-run wiring for a Keep Adapter that runs no program", () => {
  test("keepFor wires a client Keep Adapter without invoking or passing a program helper, and runs ready, put and find", async () => {
    const home = testFolder("keep-client-");
    try {
      writeFileSync(join(home, "settings.json"), bothSettings);
      const { adapter, state } = fakeClientKeepAdapter(home);
      let programCalls = 0;
      const programs = {
        inspect: () => {
          programCalls += 1;
          return Promise.reject(new Error("inspect must not run"));
        },
        domain: () => {
          programCalls += 1;
          throw new Error("domain must not run");
        },
      };
      const wired = await keepFor(adapter, programs, { current: undefined });
      if (!wired.ok) throw new Error(wired.message);
      const copy = keepCopyFor({
        artifact: "art-run-client",
        audio: new TextEncoder().encode("made-up audio bytes"),
        sourceText: "# Made up\n",
        provenance: { sourceName: "made-up.md" },
      });
      const beforePut = await wired.port.find(copy.contentHash);
      const kept = await wired.port.put(copy);
      const afterPut = await wired.port.find(copy.contentHash);
      expect({
        programCalls,
        makeArgCounts: state.makeArgCounts,
        readyCalls: state.readyCalls,
        received: state.received,
        beforePut,
        kept,
        afterPut,
      }).toEqual({
        programCalls: 0,
        makeArgCounts: [0],
        readyCalls: 1,
        received: { folder: keepFolder, account: madeUpAccount },
        beforePut: undefined,
        kept: { name: copy.name, contentHash: copy.contentHash },
        afterPut: { name: copy.name, contentHash: copy.contentHash },
      });
    } finally {
      rmSync(home, { recursive: true });
    }
  });

  test("artifact promote runs ready, put and find on a client Keep Adapter with user Layer Settings and zero program calls", async () => {
    let client: RecordedClient | undefined;
    const studio = skeleton({
      keepAdapter: (stateRoot) => {
        const wired = fakeClientKeepAdapter(stateRoot);
        client = wired.state;
        return wired.adapter;
      },
    });
    try {
      const key = await makePreview(studio, "run-client-promote");
      const where = join(studio.stateRoot, "settings.json");
      const refused = await studio.run(["artifact", "promote", key]);
      mkdirSync(studio.stateRoot, { recursive: true });
      writeFileSync(where, bothSettings);
      const promoted = await studio.run(["artifact", "promote", key]);
      const admitted = readdirSync(studio.stateRoot, { recursive: true })
        .map((name) => join(studio.stateRoot, String(name)))
        .filter((path) => statSync(path).isFile())
        .flatMap((path) =>
          readFileSync(path, "utf8")
            .split("\n")
            .filter((line) => line.includes('"delegate-admitted"')),
        );
      expect({
        refusedCause: refused.causeCode,
        promotedCause: promoted.causeCode,
        makeArgCounts: client?.makeArgCounts,
        readyCalls: client?.readyCalls,
        received: client?.received,
        puts: client?.keep.puts.length,
        calls: client?.keep.calls.map((call) => call.split(" ")[0]),
        admitted: admitted.length,
      }).toEqual({
        refusedCause: "DOMAIN_KEEP_REFUSED",
        promotedCause: "SUCCESS_COMPLETED",
        makeArgCounts: [0, 0],
        readyCalls: 1,
        received: { folder: keepFolder, account: madeUpAccount },
        puts: 1,
        calls: ["find", "put", "find"],
        admitted: 0,
      });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });

  test("artifact promote plan prints the client Keep Adapter's keep-folder and keep-account Settings from the user Layer", async () => {
    const studio = skeleton({
      keepAdapter: (stateRoot) => fakeClientKeepAdapter(stateRoot).adapter,
    });
    try {
      const key = await makePreview(studio, "run-client-plan");
      const plan = async (): Promise<unknown> => {
        const { data } = await studio.run(["artifact", "promote", "plan", key]);
        return typeof data === "object" && data !== null
          ? Object.getOwnPropertyDescriptor(data, "keepSettings")?.value
          : undefined;
      };
      const where = join(studio.stateRoot, "settings.json");
      const unset: unknown = await plan();
      writeFileSync(where, bothSettings);
      expect({ unset, set: await plan() }).toEqual({
        unset: [
          {
            name: "keep-folder",
            layer: "user",
            refused: `The keep-folder Setting is not set in the user Layer at ${where}. Write { "keep-folder": "<the ID of a Drive folder you own>" } to ${where}, then run this command again.`,
          },
          {
            name: "keep-account",
            layer: "user",
            refused: `The keep-account Setting is not set in the user Layer at ${where}. Add { "keep-account": "<the Google account that owns the keep-folder>" } to ${where}, then run this command again.`,
          },
        ],
        set: [
          {
            name: "keep-folder",
            value: keepFolder,
            layer: "user",
            from: where,
          },
          {
            name: "keep-account",
            value: madeUpAccount,
            layer: "user",
            from: where,
          },
        ],
      });
    } finally {
      rmSync(studio.home, { recursive: true });
    }
  });
});
