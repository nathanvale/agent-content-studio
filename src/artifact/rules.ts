import type { Parsed, Refused } from "../pack/rules.ts";
import {
  audioOverviewSettings,
  infographicSettings,
  memeImageSettings,
} from "../settings/rules.ts";
import type { KindSettings } from "../settings/rules.ts";

const keyPattern = /^[a-z0-9][a-z0-9-]{2,63}$/;

function refuse(cause: string, repair: string): Refused {
  return { ok: false, cause, repair };
}

export class RunKey {
  private readonly brand = "run";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<RunKey> {
    return keyPattern.test(raw)
      ? { ok: true, value: new RunKey(raw) }
      : refuse(
          `The Run key ${JSON.stringify(raw)} is not 3 to 64 lower-case letters, digits or dashes`,
          "Pass a Run key such as run-2026-001, or leave out --run to start a new Run.",
        );
  }
}

export class ArtifactKey {
  private readonly brand = "artifact";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<ArtifactKey> {
    return /^art-[a-z0-9][a-z0-9-]{2,63}$/.test(raw)
      ? { ok: true, value: new ArtifactKey(raw) }
      : refuse(
          `The Artifact key ${JSON.stringify(raw)} is not a key this tool gives`,
          "Use an Artifact key that state report lists, such as art-run-2026-001.",
        );
  }
  static forRun(run: RunKey): ArtifactKey {
    return new ArtifactKey(`art-${run.text}`);
  }
}

export class JobKey {
  private readonly brand = "job";
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(raw: string): Parsed<JobKey> {
    return /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(raw)
      ? { ok: true, value: new JobKey(raw) }
      : refuse(
          `The Studio returned the Job key ${JSON.stringify(raw)}, which is not a Job key`,
          "Run state report, then check the Studio's Jobs by hand.",
        );
  }
}

export type Stage = "preview" | "final";

export function requestKeyFor(owner: string, stage: Stage): string {
  return `${owner}:${stage}`;
}

export function decideMake(stage: Stage | null): Parsed<"preview"> {
  switch (stage) {
    case null:
    case "preview":
      return { ok: true, value: "preview" };
    case "final":
      return refuse(
        "This Run's Artifact is already final, and a final Artifact never changes",
        "Leave out --run to make a new Preview in a new Run.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
}

export function decidePromote(stage: Stage): Parsed<"final"> {
  switch (stage) {
    case "preview":
      return { ok: true, value: "final" };
    case "final":
      return refuse(
        "The Artifact is already final, and a final Artifact never changes",
        "Publish it with episode publish, or make a new Preview with artifact make.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
}

function decideAudioPublish(stage: Stage): Parsed<"final"> {
  switch (stage) {
    case "final":
      return { ok: true, value: "final" };
    case "preview":
      return refuse(
        "The Artifact is a Preview, and a Preview never reaches a Feed",
        "Promote it first with artifact promote, then publish the final Artifact.",
      );
    default: {
      const unhandled: never = stage;
      return unhandled;
    }
  }
}

function refuseInfographicPublish(): Refused {
  return refuse(
    "The Artifact is an infographic, and only an audio Artifact becomes an Episode",
    "Publish a final audio Artifact instead.",
  );
}

function refuseMemePublish(): Refused {
  return refuse(
    "The Artifact is a meme image, and only an audio Artifact becomes an Episode",
    "Publish a final audio Artifact instead.",
  );
}

const artifactKindNames = [
  "audio-overview",
  "infographic",
  "meme-image",
] as const;

export type ArtifactKind = (typeof artifactKindNames)[number];

export function artifactKindOf(raw: unknown): ArtifactKind | undefined {
  return artifactKindNames.find((name) => name === raw);
}

type SharedParts = {
  readonly settings: KindSettings;
  readonly keepPaths: { readonly artifact: string; readonly source: string };
  readonly decidePublish: (stage: Stage) => Parsed<"final">;
};

type SharedPlan = {
  readonly finalText: (artifact: ArtifactKey) => string;
  readonly studioCalls: readonly string[];
  readonly keepCalls: readonly string[];
  readonly quota: { readonly studioJobs: number };
};

type QueuedJobKind = SharedParts & {
  readonly studioShape: "queued-job";
  readonly missingJob: (recorded: JobKey) => Refused;
  readonly becomesFinal: "made-again";
  readonly plan: SharedPlan & {
    readonly previewText: (source: string, profile: string) => string;
  };
};

type ImageKind = SharedParts & {
  readonly studioShape: "image";
  readonly becomesFinal: "as-it-is";
  readonly plan: SharedPlan;
};

export type KindEntry = QueuedJobKind | ImageKind;

export const artifactKinds = {
  "audio-overview": {
    settings: audioOverviewSettings,
    studioShape: "queued-job",
    missingJob: (recorded) =>
      refuse(
        `The Studio does not list Job ${recorded.text}, which user state records for this request`,
        "Run the same command again first, because a Studio can list a Job late. If the Job is still not listed, start a new Run: run artifact make without --run, and promote the new Preview.",
      ),
    becomesFinal: "made-again",
    keepPaths: { artifact: "data/audio.m4a", source: "data/source.md" },
    decidePublish: decideAudioPublish,
    plan: {
      previewText: (source, profile) =>
        `Plan: one Studio Job makes a Preview of ${source} under the ${profile} Profile.`,
      finalText: (artifact) =>
        `Plan: one Studio Job makes ${artifact.text} final, then the Keep Port keeps its copy.`,
      studioCalls: ["create one audio Job", "wait for the Job"],
      keepCalls: ["put one copy of the audio, Source and Provenance"],
      quota: { studioJobs: 1 },
    },
  },
  infographic: {
    settings: infographicSettings,
    studioShape: "image",
    becomesFinal: "as-it-is",
    keepPaths: { artifact: "data/image.png", source: "data/source.md" },
    decidePublish: refuseInfographicPublish,
    plan: {
      finalText: (artifact) =>
        `Plan: ${artifact.text} becomes final exactly as it is, with nothing sent to a Studio, then the Keep Port keeps its copy.`,
      studioCalls: [],
      keepCalls: [
        "put one copy of the picture, its written description, the note, any Outline and Provenance",
      ],
      quota: { studioJobs: 0 },
    },
  },
  "meme-image": {
    settings: memeImageSettings,
    studioShape: "image",
    becomesFinal: "as-it-is",
    keepPaths: { artifact: "data/image.png", source: "data/concept.json" },
    decidePublish: refuseMemePublish,
    plan: {
      finalText: (artifact) =>
        `Plan: ${artifact.text} becomes final exactly as it is, with nothing sent to a Studio, then the Keep Port keeps its copy.`,
      studioCalls: [],
      keepCalls: ["put one copy of the picture, Concept and Provenance"],
      quota: { studioJobs: 0 },
    },
  },
} as const satisfies Record<ArtifactKind, KindEntry>;
