import { parseStrictJson } from "../catalogue/strict-text.ts";
import type { BytesQuestion } from "../doctor/rules.ts";
import { fieldOf } from "../settings/rules.ts";

function refuse(cause: string) {
  return { ok: false, cause } as const;
}

export const gogCredentialQuestion: BytesQuestion = {
  flag: "google-client",
  check: "keep.client.present",
  text: "Which Google client file should Setup hand to gog?",
  allowed:
    "the JSON file Google Cloud gives for an OAuth client of type Desktop app",
  parse(bytes) {
    const file = parseStrictJson(bytes);
    if (file.kind !== "ok") return refuse("it is not a UTF-8 JSON file");
    const client = fieldOf(file.value, "installed");
    if (client === undefined && fieldOf(file.value, "web") !== undefined)
      return refuse(
        "it holds a Web application client, and a sign-in from this Mac needs a Desktop app client",
      );
    return ["client_id", "client_secret"].every((key) => {
      const value = fieldOf(client, key);
      return typeof value === "string" && value.trim() !== "";
    })
      ? { ok: true }
      : refuse(
          "it holds no Desktop app client with a client_id and a client_secret",
        );
  },
};
