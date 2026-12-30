import { describe, expect, test } from "bun:test";
import {
  mkdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { readPrivateFolderSetting } from "../src/commands/private-folder-settings.ts";
import {
  isPathInFolder,
  resolvePrivateFolderSetting,
} from "../src/settings/private-folder.ts";
import { testFolder } from "./support/test-folder.ts";

describe("private-folder pure Setting rules (Promise 3)", () => {
  const where = "/made-up/state/settings.json";

  test("missing setting returns not-set", () => {
    expect(resolvePrivateFolderSetting(undefined, where)).toEqual({
      status: "not-set",
      where,
    });
    expect(resolvePrivateFolderSetting({}, where)).toEqual({
      status: "not-set",
      where,
    });
  });

  test("accepts a valid absolute path verbatim without trimming or modifying", () => {
    const valid = "/made-up/private-studio";
    expect(
      resolvePrivateFolderSetting({ "private-folder": valid }, where),
    ).toEqual({
      status: "set",
      path: valid,
    });
    const atLimit = `/${"a".repeat(1023)}`;
    expect(atLimit.length).toBe(1024);
    expect(
      resolvePrivateFolderSetting({ "private-folder": atLimit }, where),
    ).toEqual({
      status: "set",
      path: atLimit,
    });
  });

  test.each([
    ["non-string number", 42, "text"],
    ["non-string null", null, "text"],
    ["empty string", "", "1 to 1024"],
    ["over-long path (1025 chars)", `/${"a".repeat(1024)}`, "1 to 1024"],
    ["NUL control character", "/made-up/priv\u0000ate", "control"],
    ["newline control character", "/made-up/priv\nate", "control"],
    ["tab control character", "/made-up/priv\tate", "control"],
    ["DEL control character", "/made-up/priv\u007fate", "control"],
    ["tilde path", "~/private-studio", "absolute"],
    ["bare tilde", "~", "absolute"],
    ["relative path", "private-studio", "absolute"],
    ["dot-relative path", "./private-studio", "absolute"],
    ["leading space (not trimmed)", " /made-up/private-studio", "absolute"],
    ["parent step in middle", "/made-up/../private-studio", ".."],
    ["parent step at end", "/made-up/..", ".."],
    ["root parent step", "/..", ".."],
  ])(
    "refuses %s with cause and made-up absolute repair",
    (_label, value, expectedCause) => {
      const result = resolvePrivateFolderSetting(
        { "private-folder": value },
        where,
      );
      expect(result.status).toBe("unusable");
      if (result.status !== "unusable") return;
      expect(result.where).toBe(where);
      expect(result.cause.toLowerCase()).toContain(expectedCause.toLowerCase());
      expect(result.repair).toContain(where);
      expect(result.repair).toContain("/path/to/private-studio");
    },
  );

  test("generated property test (seed=20261230): path class rules hold across 120 generated inputs", () => {
    let state = 20261230 >>> 0;
    const nextInt = (max: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state % max;
    };
    const safeChars = "abcdefghijklmnopqrstuvwxyz0123456789-_ .";
    const randomSegment = (len: number) => {
      let out = "";
      for (let i = 0; i < len; i += 1) {
        out += safeChars[nextInt(safeChars.length)] ?? "a";
      }
      return out === ".." ? "aa" : out;
    };

    for (let round = 0; round < 120; round += 1) {
      const kind = round % 6;
      if (kind === 0) {
        const segCount = 1 + nextInt(4);
        const parts: string[] = [];
        for (let s = 0; s < segCount; s += 1) {
          parts.push(randomSegment(1 + nextInt(12)));
        }
        const path = `/${parts.join("/")}`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": path },
          where,
        );
        expect(result).toEqual({ status: "set", path });
      } else if (kind === 1) {
        const path = `${randomSegment(1 + nextInt(8))}/${randomSegment(1 + nextInt(8))}`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": path },
          where,
        );
        expect(result.status).toBe("unusable");
      } else if (kind === 2) {
        const path = `~/${randomSegment(1 + nextInt(8))}`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": path },
          where,
        );
        expect(result.status).toBe("unusable");
      } else if (kind === 3) {
        const path = `/${randomSegment(3)}/../${randomSegment(3)}`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": path },
          where,
        );
        expect(result.status).toBe("unusable");
      } else if (kind === 4) {
        const code = nextInt(32);
        const path = `/made-up/${String.fromCharCode(code)}folder`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": path },
          where,
        );
        expect(result.status).toBe("unusable");
      } else {
        const over = `/${"x".repeat(1024 + nextInt(20))}`;
        const result = resolvePrivateFolderSetting(
          { "private-folder": over },
          where,
        );
        expect(result.status).toBe("unusable");
      }
    }
  });
});

describe("private-folder checkout containment (Promise 4)", () => {
  test("refuses checkout, folder inside it, and symlinks to either; allows sibling with shared prefix", () => {
    const base = testFolder("acs-private-checkout-");
    try {
      const checkout = join(base, "studio-repo");
      const inside = join(checkout, "nested");
      const sibling = join(base, "studio-repo-private");
      const linkToCheckout = join(base, "link-checkout");
      const linkToInside = join(base, "link-inside");
      const stateRoot = join(base, "state");
      mkdirSync(inside, { recursive: true });
      mkdirSync(sibling, { recursive: true });
      mkdirSync(stateRoot, { recursive: true });
      symlinkSync(checkout, linkToCheckout);
      symlinkSync(inside, linkToInside);

      const realCheckout = realpathSync(checkout);
      const realSibling = realpathSync(sibling);
      expect(isPathInFolder(realCheckout, realCheckout)).toBe(true);
      expect(isPathInFolder(realpathSync(inside), realCheckout)).toBe(true);
      expect(isPathInFolder(realSibling, realCheckout)).toBe(false);

      for (const forbidden of [
        checkout,
        inside,
        join(checkout, "not-yet-created"),
        linkToCheckout,
        linkToInside,
      ]) {
        writeFileSync(
          join(stateRoot, "settings.json"),
          JSON.stringify({ "private-folder": forbidden }),
        );
        const read = readPrivateFolderSetting(stateRoot, checkout);
        expect(read.status, forbidden).toBe("unusable");
        if (read.status === "unusable") {
          expect(read.cause).toContain("outside");
          expect(read.repair).toContain("/path/to/private-studio");
        }
      }

      writeFileSync(
        join(stateRoot, "settings.json"),
        JSON.stringify({ "private-folder": sibling }),
      );
      expect(readPrivateFolderSetting(stateRoot, checkout)).toEqual({
        status: "set",
        path: sibling,
      });
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});
