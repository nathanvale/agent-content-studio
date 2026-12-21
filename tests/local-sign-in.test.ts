import { expect, test } from "bun:test";
import { localSignIn } from "../src/shared/local-sign-in.ts";

test.each([
  ["a Mac with nothing set", {}, "darwin"],
  ["Linux with an X display", { DISPLAY: ":0" }, "linux"],
  ["Linux with a Wayland display", { WAYLAND_DISPLAY: "wayland-0" }, "linux"],
  ["an empty SSH variable", { SSH_CONNECTION: "" }, "darwin"],
] as const)("%s has a usable screen", (_label, environment, platform) => {
  expect(localSignIn(environment, platform)).toEqual({ ok: true });
});

test.each([
  ["SSH_CONNECTION", "made-up 22", "darwin"],
  ["SSH_CLIENT", "made-up 22", "darwin"],
  ["SSH_TTY", "/dev/made-up", "linux"],
] as const)(
  "%s says the run came in over SSH, without printing its value",
  (name, value, platform) => {
    expect(localSignIn({ [name]: value, DISPLAY: ":0" }, platform)).toEqual({
      ok: false,
      cause: `this run came in over SSH (${name} is set)`,
    });
  },
);

test("Linux with no display has no usable screen", () => {
  expect(localSignIn({ DISPLAY: "" }, "linux")).toEqual({
    ok: false,
    cause: "this run has no display (DISPLAY and WAYLAND_DISPLAY are not set)",
  });
});
