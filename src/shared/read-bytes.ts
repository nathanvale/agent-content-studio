import {
  type RootedFileResult,
  readRootedFile,
} from "agent-cli-kernel/rooted-file";

type ReadResult =
  | RootedFileResult
  | { readonly kind: "unopened"; readonly code: string };

const systemErrorCode = /^E[A-Z0-9]+$/;

export function readBytes(
  root: string,
  path: string,
  limitBytes: number,
): ReadResult {
  try {
    return readRootedFile(root, path, limitBytes);
  } catch (error) {
    const code: unknown = Reflect.get(Object(error), "code");
    if (typeof code === "string" && systemErrorCode.test(code))
      return { kind: "unopened", code };
    throw error;
  }
}
