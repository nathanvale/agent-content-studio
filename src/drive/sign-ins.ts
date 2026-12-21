import { fieldOf } from "../settings/rules.ts";

type SignIn = {
  readonly email: string;
  readonly client: string;
  readonly serviceAccount: boolean;
  readonly services: readonly string[];
  readonly createdAt: number | undefined;
  readonly valid: boolean;
  readonly error: string;
};

type AccountStatus = {
  readonly credentialExists: boolean;
  readonly client: string;
  readonly serviceAccount: boolean;
};

const defaultClient = "default";

function textAt(entry: unknown, key: string): string {
  const value = fieldOf(entry, key);
  return typeof value === "string" ? value : "";
}

function signInOf(entry: unknown): SignIn | undefined {
  const email = fieldOf(entry, "email");
  if (typeof email !== "string") return undefined;
  const createdAt = Date.parse(textAt(entry, "created_at"));
  const client = textAt(entry, "client").trim();
  const services = fieldOf(entry, "services");
  return {
    email,
    client: client === "" ? defaultClient : client,
    serviceAccount: textAt(entry, "auth") === "service_account",
    services: Array.isArray(services) ? services.map(String) : [],
    createdAt: Number.isNaN(createdAt) ? undefined : createdAt,
    valid: fieldOf(entry, "valid") === true,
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
  return client === ""
    ? undefined
    : {
        credentialExists: fieldOf(account, "credentials_exists") === true,
        client,
        serviceAccount: textAt(account, "auth_preferred") === "service_account",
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

export function signInForOther({ services }: SignIn): boolean {
  return services.some((service) => service !== "drive");
}
