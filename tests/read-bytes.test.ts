import { describe, expect, test } from "bun:test";
import { readBytes } from "../src/shared/read-bytes.ts";

class Failure extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`made-up ${code}`);
    this.code = code;
  }
}

const readFailingWith = (code: string) =>
  readBytes("/made-up", "note.md", 16, () => {
    throw new Failure(code);
  });

describe("readBytes sorts a failed read by its system error code", () => {
  test.each<[string, ReturnType<typeof readBytes>]>([
    ["ENOENT", { kind: "missing" }],
    ["ENOTDIR", { kind: "missing" }],
    ["EACCES", { kind: "locked", code: "EACCES" }],
    ["EPERM", { kind: "locked", code: "EPERM" }],
    ["EIO", { kind: "unopened", code: "EIO" }],
    ["EMFILE", { kind: "unopened", code: "EMFILE" }],
  ])("%s", (code, expected) => {
    expect(readFailingWith(code)).toEqual(expected);
  });

  test.each(["EBADF", "ERR_INVALID_ARG_VALUE"])(
    "%s is a bug here, so it still throws",
    (code) => {
      expect(() => readFailingWith(code)).toThrow(`made-up ${code}`);
    },
  );
});
