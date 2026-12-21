import { fieldOf } from "../settings/rules.ts";

export function googleClientCause(file: unknown): string | undefined {
  const client = fieldOf(file, "installed");
  if (client === undefined && fieldOf(file, "web") !== undefined)
    return "it holds a Web application client, and a sign-in from this Mac needs a Desktop app client";
  return ["client_id", "client_secret"].every((key) => {
    const value = fieldOf(client, key);
    return typeof value === "string" && value.trim() !== "";
  })
    ? undefined
    : "it holds no Desktop app client with a client_id and a client_secret";
}
