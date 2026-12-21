# `agent-content-studio`

A Bun command-line tool on the CLI kernel.

Source packet: `https://github.com/nathanvale/agent-content-studio`

On a new Mac, run `xcode-select --install` first and let it finish, because git needs it.

```sh
curl -fsSL https://mise.run | sh
export PATH="$HOME/.local/bin:$PATH"
git clone https://github.com/nathanvale/agent-content-studio
cd agent-content-studio
mise run setup
```

Setup installs the pinned tools and packages, then tells you what it needs, such as which Google accounts to use. Run it again with those, and it starts the NotebookLM and Google sign-ins for you to finish and makes the Drive Keep folder.
Where a message says `agent-content-studio setup`, run `mise run setup`; run other tools through mise, as in `mise exec -- nlm --help`.

Contributors: `mise exec -- bun run start --help` lists the commands; run `mise exec -- bun run check` before you push.

Commit every path Bootstrap wrote, the `.claude/skills/` links included; "First commit" in `AGENTS.md` has the staging line.

## Adding a command

Declare it in `src/commands.ts` and add it to the `commands` list there.
`src/cli.ts` hands that list to the kernel, which parses input, routes, and
prints the result.

## The kernel

The kernel repository owns the kernel. `package.json` pins it to one kernel
commit, and an install places it under `node_modules/`. Do not edit it there:
change the kernel in the kernel repository.

A command gets an add-on's capability only when `installedAddons` in
`src/cli.ts` lists it. The add-ons ship under `agent-cli-kernel/addons/`.
