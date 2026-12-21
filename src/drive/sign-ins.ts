import { fieldOf } from "../settings/rules.ts";

export const signInFlags = ["--services", "drive", "--drive-scope", "file"];
export const signInText = `Look at the keep-account Setting's account in gog auth list --json first. If it has no sign-in there, or its scopes show only drive.file, run gog auth add <keep-account> ${signInFlags.join(" ")}. A new sign-in replaces a wider one and narrows it, so to keep that access sign in again with the services and scopes it has now, drive among them.`;

type SignIn = {
  readonly email: string;
  readonly client: string;
  readonly serviceAccount: boolean;
  readonly services: readonly string[];
  readonly scopes: readonly string[];
  readonly createdAt: number | undefined;
  readonly valid: boolean | undefined;
  readonly error: string;
};

type AccountStatus = {
  readonly clientExists: boolean;
  readonly client: string;
  readonly serviceAccount: boolean;
};

const defaultClient = "default";
const thisToolScopes = new Set([
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
  "email",
  "openid",
]);

function textAt(entry: unknown, key: string): string {
  const value = fieldOf(entry, key);
  return typeof value === "string" ? value : "";
}

function textsAt(entry: unknown, key: string): readonly string[] | undefined {
  const value = fieldOf(entry, key) ?? [];
  return Array.isArray(value) && value.every((each) => typeof each === "string")
    ? value
    : undefined;
}

function signInOf(entry: unknown): SignIn | undefined {
  const email = textAt(entry, "email");
  const auth = textAt(entry, "auth");
  const services = textsAt(entry, "services");
  const scopes = textsAt(entry, "scopes");
  const rawClient = fieldOf(entry, "client") ?? "";
  if (
    typeof rawClient !== "string" ||
    email === "" ||
    auth === "" ||
    services === undefined ||
    scopes === undefined
  )
    return undefined;
  const createdAt = Date.parse(textAt(entry, "created_at"));
  const client = rawClient.trim();
  const valid = fieldOf(entry, "valid");
  return {
    email,
    client: client === "" ? defaultClient : client,
    serviceAccount: auth === "service_account",
    services,
    scopes,
    createdAt: Number.isNaN(createdAt) ? undefined : createdAt,
    valid: typeof valid === "boolean" ? valid : undefined,
    error: textAt(entry, "error"),
  };
}

export function signInsOf(listed: unknown): readonly SignIn[] | undefined {
  const accounts = fieldOf(listed, "accounts");
  if (!Array.isArray(accounts)) return undefined;
  const entries: readonly unknown[] = accounts;
  const signIns = entries.map(signInOf);
  return signIns.every((signIn) => signIn !== undefined) ? signIns : undefined;
}

export function accountStatusOf(status: unknown): AccountStatus | undefined {
  const account = fieldOf(status, "account");
  const client = textAt(account, "client");
  const clientExists = fieldOf(account, "credentials_exists");
  const preferred = textAt(account, "auth_preferred");
  return client === "" || typeof clientExists !== "boolean" || preferred === ""
    ? undefined
    : {
        clientExists,
        client,
        serviceAccount: preferred === "service_account",
      };
}

type AccountSignIn =
  | { readonly kind: "ready"; readonly signIn: SignIn }
  | { readonly kind: "other-client" }
  | { readonly kind: "none" };

export function accountSignInFrom(
  signIns: readonly SignIn[],
  email: string,
  status: AccountStatus,
): AccountSignIn {
  const own = signIns.filter(
    (signIn) => signIn.email.toLowerCase() === email.toLowerCase(),
  );
  const signIn = own.find((each) =>
    status.serviceAccount
      ? each.serviceAccount
      : !each.serviceAccount && each.client === status.client,
  );
  if (signIn !== undefined) return { kind: "ready", signIn };
  return { kind: own.length === 0 ? "none" : "other-client" };
}

export function signInForDrive({ serviceAccount, services }: SignIn): boolean {
  return serviceAccount || services.length === 0 || services.includes("drive");
}

export function signInFromSetup({ services, scopes }: SignIn): boolean {
  return (
    services.length > 0 &&
    scopes.length > 0 &&
    scopes.every((scope) => thisToolScopes.has(scope))
  );
}
