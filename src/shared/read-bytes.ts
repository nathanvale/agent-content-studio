import {
  type RootedFileResult,
  readRootedFile,
} from "agent-cli-kernel/rooted-file";

type ReadResult =
  | RootedFileResult
  | { readonly kind: "locked"; readonly code: "EACCES" | "EPERM" }
  | { readonly kind: "unopened"; readonly code: string };

const systemErrorCode = /^E[A-Z0-9]+$/;

export function readBytes(
  root: string,
  path: string,
  limitBytes: number,
  read: typeof readRootedFile = readRootedFile,
): ReadResult {
  try {
    return read(root, path, limitBytes);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    if (code === "EACCES" || code === "EPERM") return { kind: "locked", code };
    if (
      typeof code === "string" &&
      code !== "EBADF" &&
      systemErrorCode.test(code)
    )
      return { kind: "unopened", code };
    throw error;
  }
}
