import type { ArtifactRecord } from "../catalogue/artifact-record.ts";
import type { ResolvedSettings } from "../settings/rules.ts";
import { parsePackReference } from "../pack/rules.ts";
import type { PackReference, Parsed, Refused } from "../pack/rules.ts";
import {
  damagedLock,
  nextRepair,
  readLock,
  keepLock,
  sha256InFolder,
} from "./pack-locks.ts";
import type { LockTarget } from "./pack-locks.ts";
import { packReferencesIn, privatePacksIn } from "./private-packs.ts";
import { privateFolderFor } from "./pack-next-plan.ts";
import type { CauseRefused } from "./preflight.ts";
import { archetypesPart, packsPart, rootProblem } from "./private-parts.ts";
import type { FolderPart } from "./private-parts.ts";
import type { Wiring } from "./wiring.ts";

type PackLock = {
  readonly target: LockTarget;
  readonly state: "not-locked" | "locked" | "differs";
  readonly nextRepair: string | null;
};

type UsedPacks = {
  readonly packs: ResolvedSettings["packs"];
  readonly archetypes: readonly ResolvedSettings["archetypes"][number][];
};

export function packsAndArchetypesOf(record: ArtifactRecord): UsedPacks {
  return record.kind === "infographic"
    ? { packs: [], archetypes: [] }
    : record.provenance.settings;
}

export type PromoteLocks = {
  readonly locks: readonly PackLock[];
  readonly change: {
    readonly save: () => void;
    readonly isSaved: () => boolean;
  } | null;
};

function targetsIn(settings: UsedPacks): readonly LockTarget[] {
  const packs = settings.packs.flatMap(
    ({ reference, sha256, private: isPrivate }) =>
      isPrivate === true && sha256 !== null
        ? [{ part: packsPart, reference, sha256 } as const]
        : [],
  );
  const archetypes = settings.archetypes.flatMap(
    ({ name, version, privateSha256 }) => {
      const reference = parsePackReference(`${name}@${String(version)}`);
      return privateSha256 === undefined || reference === undefined
        ? []
        : [
            {
              part: archetypesPart,
              reference,
              sha256: privateSha256,
            } as const,
          ];
    },
  );
  return [...packs, ...archetypes];
}

type NotInUse = Readonly<Record<FolderPart, readonly PackReference[]>>;

function notInUseIn(wiring: Wiring, folder: string): NotInUse {
  const found = privatePacksIn(folder, packReferencesIn(wiring.packs));
  return found.ok ? found.value.notInUse : { packs: [], archetypes: [] };
}

function lockFor(
  folder: string,
  target: LockTarget,
  notInUse: NotInUse,
): Parsed<PackLock> {
  const lock = readLock(folder, target);
  if (lock.kind === "damaged") return damagedLock(folder, target);
  const lockedSha256 = lock.kind === "locked" ? lock.sha256 : target.sha256;
  const current = sha256InFolder(folder, target);
  return {
    ok: true,
    value: {
      target,
      state:
        lock.kind === "none"
          ? "not-locked"
          : lock.sha256 === target.sha256
            ? "locked"
            : "differs",
      nextRepair:
        current === null ||
        current === lockedSha256 ||
        notInUse[target.part].includes(target.reference)
          ? null
          : nextRepair(folder, target),
    },
  };
}

function refusal({
  cause,
  repair,
}: Refused): CauseRefused<"DOMAIN_PACK_UNREADABLE"> {
  return {
    ok: false,
    causeCode: "DOMAIN_PACK_UNREADABLE",
    message: `This picture used a private Pack, and that version must be locked before the picture becomes final. ${cause}. ${repair} Then run artifact promote plan again; the Preview is as it was.`,
  };
}

export function promoteLocksFor(
  wiring: Wiring,
  settings: UsedPacks,
):
  | { readonly ok: true; readonly value: PromoteLocks }
  | CauseRefused<"DOMAIN_PACK_UNREADABLE"> {
  const targets = targetsIn(settings);
  if (targets.length === 0)
    return {
      ok: true,
      value: { locks: [], change: null },
    };
  const folder = privateFolderFor(wiring);
  if (!folder.ok) return refusal(folder);
  const root = rootProblem(folder.value);
  if (root !== null) return refusal(root);
  const notInUse = notInUseIn(wiring, folder.value);
  const locks: PackLock[] = [];
  for (const target of targets) {
    const lock = lockFor(folder.value, target, notInUse);
    if (!lock.ok) return refusal(lock);
    locks.push(lock.value);
  }
  return {
    ok: true,
    value: {
      locks,
      change: {
        save: () => {
          for (const target of targets) keepLock(folder.value, target);
        },
        isSaved: () =>
          targets.every(
            (target) => readLock(folder.value, target).kind === "locked",
          ),
      },
    },
  };
}

export function lockViews(locks: readonly PackLock[]) {
  return locks.map(({ target, state, nextRepair: repair }) => ({
    part: target.part,
    reference: target.reference,
    state,
    edited: repair !== null,
  }));
}

function namesWith(
  locks: readonly PackLock[],
  keep: (lock: PackLock) => boolean,
): string {
  return locks
    .filter(keep)
    .map(({ target }) => target.reference)
    .join(", ");
}

export function lockNotes(locks: readonly PackLock[]): string {
  const toLock = namesWith(locks, ({ state }) => state === "not-locked");
  const differs = namesWith(locks, ({ state }) => state === "differs");
  const edits = locks.flatMap(({ target, nextRepair: repair }) =>
    repair === null
      ? []
      : [
          ` ${target.reference} in your private folder has been edited since. The edit is untouched, and it will not be used until it is a new version: ${repair}.`,
        ],
  );
  return [
    toLock === ""
      ? ""
      : ` Approving locks these private versions as this picture used them, so a later edit needs a next version: ${toLock}.`,
    differs === ""
      ? ""
      : ` Already locked to other wording than this picture used: ${differs}. The picture still becomes final, and its Provenance keeps its own fingerprint.`,
    ...edits,
  ].join("");
}

export function lockedNotes(wiring: Wiring, settings: UsedPacks): string {
  const found = promoteLocksFor(wiring, settings);
  if (!found.ok) return "";
  const { locks } = found.value;
  const locked = namesWith(locks, ({ state }) => state === "locked");
  return `${locked === "" ? "" : ` Locked as this picture used them: ${locked}.`}${lockNotes(locks)}`;
}
