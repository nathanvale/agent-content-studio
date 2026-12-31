import { fieldOf } from "../../../src/pack/rules.ts";

const choices = {
  signIn: ["signed-in", "expired", "signed-out", "no-account-line"],
  version: ["version", "old-version"],
  usage: ["usage-both", "usage-rolling", "usage-unknown", "usage-left"],
  create: [
    "started",
    "limit",
    "limit-and-started",
    "rejected",
    "no-clear-answer",
    "lost-answer",
  ],
  notebookCreate: ["made", "lost-answer"],
  sourceAdd: ["added", "failed"],
  studioStatus: ["listed", "unreadable"],
  download: ["whole", "broken", "failed", "missing"],
  ending: ["completed", "failed"],
} as const;

type Choices = typeof choices;

export type NotebookScript = {
  readonly [Key in keyof Choices]: Choices[Key][number];
} & { readonly looksUntilListed: number; readonly looksUntilDone: number };

export type MadeUpJob = {
  readonly id: string;
  readonly type: string;
  readonly args: readonly string[];
  looksUntilListed: number;
  looksUntilDone: number;
  readonly ending: NotebookScript["ending"];
};

export type MadeUpNotebook = {
  readonly id: string;
  readonly title: string;
  readonly sources: {
    readonly id: string;
    readonly title: string;
    readonly text: string;
    readonly status: number;
  }[];
  readonly jobs: MadeUpJob[];
};

export type NotebookState = {
  readonly script: NotebookScript;
  readonly notebooks: MadeUpNotebook[];
};

function textIn(raw: unknown, key: string): string {
  return String(fieldOf(raw, key));
}

function numberIn(raw: unknown, key: string): number {
  return Number(fieldOf(raw, key));
}

function listIn(raw: unknown, key: string): readonly unknown[] {
  const list = fieldOf(raw, key);
  return Array.isArray(list) ? list : [];
}

function choiceIn<Key extends keyof Choices>(
  raw: unknown,
  key: Key,
): Choices[Key][number] {
  const options: readonly Choices[Key][number][] = choices[key];
  const found = options.find((option) => option === fieldOf(raw, key));
  if (found === undefined)
    throw new Error(`The fake nlm lost its ${key} script.`);
  return found;
}

export function notebookStateFrom(raw: unknown): NotebookState {
  const script = fieldOf(raw, "script");
  return {
    script: {
      signIn: choiceIn(script, "signIn"),
      version: choiceIn(script, "version"),
      usage: choiceIn(script, "usage"),
      create: choiceIn(script, "create"),
      notebookCreate: choiceIn(script, "notebookCreate"),
      sourceAdd: choiceIn(script, "sourceAdd"),
      studioStatus: choiceIn(script, "studioStatus"),
      download: choiceIn(script, "download"),
      ending: choiceIn(script, "ending"),
      looksUntilListed: numberIn(script, "looksUntilListed"),
      looksUntilDone: numberIn(script, "looksUntilDone"),
    },
    notebooks: listIn(raw, "notebooks").map((notebook) => ({
      id: textIn(notebook, "id"),
      title: textIn(notebook, "title"),
      sources: listIn(notebook, "sources").map((source) => ({
        id: textIn(source, "id"),
        title: textIn(source, "title"),
        text: textIn(source, "text"),
        status: numberIn(source, "status"),
      })),
      jobs: listIn(notebook, "jobs").map((job) => ({
        id: textIn(job, "id"),
        type: textIn(job, "type"),
        args: listIn(job, "args").map(String),
        looksUntilListed: numberIn(job, "looksUntilListed"),
        looksUntilDone: numberIn(job, "looksUntilDone"),
        ending: choiceIn(job, "ending"),
      })),
    })),
  };
}
