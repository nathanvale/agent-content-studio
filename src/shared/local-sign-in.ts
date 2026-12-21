export type LocalSignIn =
  | { readonly ok: true }
  | { readonly ok: false; readonly cause: string };

const sshNames = ["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"];
const displayNames = ["DISPLAY", "WAYLAND_DISPLAY"];

export function localSignIn(
  environment: Readonly<Record<string, string | undefined>>,
  platform: string,
): LocalSignIn {
  const given = (name: string) => (environment[name] ?? "") !== "";
  const ssh = sshNames.find(given);
  if (ssh !== undefined)
    return {
      ok: false,
      cause: `this run came in over SSH (${ssh} is set)`,
    };
  return platform !== "linux" || displayNames.some(given)
    ? { ok: true }
    : {
        ok: false,
        cause: `this run has no display (${displayNames.join(" and ")} are not set)`,
      };
}
