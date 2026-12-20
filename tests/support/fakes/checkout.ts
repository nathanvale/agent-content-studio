import type { Checkout, ToolList } from "../../../src/doctor/local.ts";

const lockedKernel =
  "agent-cli-kernel@github:nathanvale/agent-cli-kernel#fe1dd3a";

const madeUpLockfile = `{
  "lockfileVersion": 3,
  "configVersion": 1,
  "workspaces": {
    "": {
      "name": "made-up-studio",
      "dependencies": {
        "agent-cli-kernel": "github:nathanvale/agent-cli-kernel#fe1dd3a73c52f78e6d07b1900b3c95f2c46464b9",
      },
      "devDependencies": {
        "turbo": "2.11.13",
        "typescript": "npm:@typescript/typescript6@6.0.2",
      },
    },
  },
  "packages": {
    "agent-cli-kernel": ["${lockedKernel}", { "dependencies": {} }, "nathanvale-agent-cli-kernel-fe1dd3a"],

    "turbo": ["turbo@2.11.13", "", {}, "sha512-made-up"],

    "typescript": ["@typescript/typescript6@6.0.2", "", {}, "sha512-made-up"],
  }
}
`;

export const installedAsLocked: ReadonlyMap<string, string> = new Map([
  [
    "agent-cli-kernel",
    "made-up/node_modules/.bun/agent-cli-kernel@github+nathanvale+agent-cli-kernel+fe1dd3a+05dc2053f5336d74/node_modules/agent-cli-kernel",
  ],
  ["turbo", "made-up/node_modules/.bun/turbo@2.11.13/node_modules/turbo"],
  [
    "typescript",
    "made-up/node_modules/.bun/@typescript+typescript6@6.0.2/node_modules/@typescript/typescript6",
  ],
]);

export const pinnedBun = (installed: boolean): ToolList => ({
  kind: "listed",
  exitCode: 0,
  stdout: JSON.stringify({
    bun: [
      {
        version: "1.4.5",
        requested_version: "1.4.5",
        source: { type: "mise.toml", path: "made-up/mise.toml" },
        installed,
        active: installed,
      },
    ],
  }),
  stderr: "",
});

type Options = {
  readonly tools?: ToolList;
  readonly lockfile?: string | undefined;
  readonly installed?: ReadonlyMap<string, string>;
};

export class FakeCheckout implements Checkout {
  readonly asked: string[] = [];
  private readonly tools: ToolList;
  private readonly lockfile: string | undefined;
  private readonly installed: ReadonlyMap<string, string>;
  constructor(options: Options = {}) {
    this.tools = options.tools ?? pinnedBun(true);
    this.lockfile = Object.hasOwn(options, "lockfile")
      ? options.lockfile
      : madeUpLockfile;
    this.installed = options.installed ?? installedAsLocked;
  }
  listTools(): Promise<ToolList> {
    this.asked.push("tools");
    return Promise.resolve(this.tools);
  }
  readLockfile(): Promise<string | undefined> {
    this.asked.push("lockfile");
    return Promise.resolve(this.lockfile);
  }
  installedFolder(name: string): Promise<string | undefined> {
    this.asked.push(`installed ${name}`);
    return Promise.resolve(this.installed.get(name));
  }
}
