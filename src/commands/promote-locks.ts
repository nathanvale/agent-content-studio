import type { ResolvedSettings } from "../settings/rules.ts";
import { packIdentityOf, versionsOf } from "../pack/next-version.ts";
import { parsePackReference } from "../pack/rules.ts";
import type { Parsed, Refused } from "../pack/rules.ts";
import {
  damagedLock,
  nextRepair,
  readLock,
  keepLock,
  sha256InFolder,
} from "./pack-locks.ts";
import type { LockTarget } from "./pack-locks.ts";
import { privateFolderFor } from "./pack-next-plan.ts";
import type { CauseRefused } from "./preflight.ts";
import {
  archetypesPart,
  namesIn,
  packsPart,
  referenceOfName,
  rootProblem,
} from "./private-parts.ts";
import type { Wiring } from "./wiring.ts";

type PackLock = {
  readonly target: LockTarget;
  readonly state: "not-locked" | "locked" | "differs";
  readonly nextRepair: string | null;
};

export type PromoteLocks = {
  readonly locks: readonly PackLock[];
  readonly save: () => void;
};

function targetsIn(settings: ResolvedSettings): readonly LockTarget[] {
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

function hasNewerVersion(
  folder: string,
  { part, reference }: LockTarget,
): boolean {
  const names = namesIn(folder, part);
  const found = (names.ok ? names.value : []).flatMap((name) => {
    const each = referenceOfName(name);
    return each === null ? [] : [each];
  });
  const [newest] = versionsOf(packIdentityOf(reference).name, found);
  return newest !== undefined && newest !== reference;
}

function lockFor(folder: string, target: LockTarget): Parsed<PackLock> {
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
        hasNewerVersion(folder, target)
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
  settings: ResolvedSettings,
):
  | { readonly ok: true; readonly value: PromoteLocks }
  | CauseRefused<"DOMAIN_PACK_UNREADABLE"> {
  const targets = targetsIn(settings);
  if (targets.length === 0)
    return {
      ok: true,
      value: { locks: [], save: () => undefined },
    };
  const folder = privateFolderFor(wiring);
  if (!folder.ok) return refusal(folder);
  const root = rootProblem(folder.value);
  if (root !== null) return refusal(root);
  const locks: PackLock[] = [];
  for (const target of targets) {
    const lock = lockFor(folder.value, target);
    if (!lock.ok) return refusal(lock);
    locks.push(lock.value);
  }
  return {
    ok: true,
    value: {
      locks,
      save: () => {
        for (const target of targets) keepLock(folder.value, target);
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

export function lockedNotes(
  wiring: Wiring,
  settings: ResolvedSettings,
): string {
  const found = promoteLocksFor(wiring, settings);
  if (!found.ok) return "";
  const { locks } = found.value;
  const locked = namesWith(locks, ({ state }) => state === "locked");
  return `${locked === "" ? "" : ` Locked as this picture used them: ${locked}.`}${lockNotes(locks)}`;
}
