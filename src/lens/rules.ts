type LensSource = {
  readonly book: string;
  readonly author: string;
  readonly line: string;
};

type LensExample = {
  readonly caption: string;
  readonly scene: string;
  readonly why: string;
};

type LensBase = {
  readonly source: LensSource;
  readonly incongruity: string;
  readonly rules: readonly [string, ...string[]];
  readonly avoid: readonly [string, ...string[]];
  readonly good: readonly [LensExample, LensExample, LensExample];
  readonly flat: LensExample;
};

type DeliveryLens = LensBase & {
  readonly slot: "delivery";
  readonly wordLimit: number;
};

type TrickLens = LensBase & {
  readonly slot: "trick";
  readonly constraint: string | null;
};

export type Lens = DeliveryLens | TrickLens;

export type LensEntry<L extends Lens = Lens> = {
  readonly pack: `${string}@${number}`;
  readonly lens: L;
};

export type ComposedLenses = {
  readonly delivery: LensEntry<DeliveryLens> | null;
  readonly trick: LensEntry<TrickLens> | null;
};

type LensRefused = {
  readonly ok: false;
  readonly cause: string;
  readonly repair: string;
};

type LensParsed<T> = { readonly ok: true; readonly value: T } | LensRefused;

export const warmthRule =
  "Laugh with both people, never only at the person who receives it. Never be sarcastic at someone's expense, and never be cruel. Say who the joke is about and why it is still kind.";

export const lensTextLimit = 300;
const shortValueLimit = 40;
const lensWordLimitMax = 12;
const lensLineLimit = 12;
const deliveryFields = [
  "slot",
  "source",
  "incongruity",
  "rules",
  "avoid",
  "wordLimit",
  "good",
  "flat",
];
const trickFields = [
  "slot",
  "source",
  "incongruity",
  "rules",
  "avoid",
  "constraint",
  "good",
  "flat",
];
const sourceFields = ["book", "author", "line"];
const exampleFields = ["caption", "scene", "why"];

function refuse(cause: string, repair: string): LensRefused {
  return { ok: false, cause, repair };
}

function isObjectRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function fieldOf(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  return Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

export function unknownFieldOf(
  value: unknown,
  known: readonly string[],
): string | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  return Object.keys(value).find((field) => !known.includes(field));
}

function isControl(code: number): boolean {
  return (
    code <= 0x1f ||
    (code >= 0x7f && code <= 0x9f) ||
    code === 0x2028 ||
    code === 0x2029
  );
}

export function refusedValueOf(value: unknown): string {
  const serialized = JSON.stringify(value) ?? "undefined";
  return serialized.length <= shortValueLimit
    ? serialized
    : `${serialized.slice(0, shortValueLimit)}...`;
}

export function plainTextOf(
  value: unknown,
  maxLength = lensTextLimit,
): string | undefined {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > maxLength
  )
    return undefined;
  for (let index = 0; index < value.length; index += 1) {
    if (isControl(value.charCodeAt(index))) return undefined;
  }
  return value;
}

function parseLine(
  value: unknown,
  pack: string,
  where: string,
): LensParsed<string> {
  const text = plainTextOf(value, lensTextLimit);
  return text === undefined
    ? refuse(
        `Pack ${pack} ${where} must be 1 to ${String(lensTextLimit)} characters on one line with no control characters`,
        `Rewrite ${where} in Pack ${pack} as one line of 1 to ${String(lensTextLimit)} characters.`,
      )
    : { ok: true, value: text };
}

function parseLineList(
  raw: unknown,
  pack: string,
  field: "rules" | "avoid",
): LensParsed<readonly [string, ...string[]]> {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > lensLineLimit)
    return refuse(
      `Pack ${pack} lens.${field} must hold 1 to ${String(lensLineLimit)} lines`,
      `Give lens.${field} in Pack ${pack} 1 to ${String(lensLineLimit)} one-line strings.`,
    );
  const lines: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const parsed = parseLine(
      raw[index],
      pack,
      `lens.${field}[${String(index)}]`,
    );
    if (!parsed.ok) return parsed;
    lines.push(parsed.value);
  }
  const [first, ...rest] = lines;
  if (first === undefined)
    return refuse(
      `Pack ${pack} lens.${field} must hold 1 to ${String(lensLineLimit)} lines`,
      `Give lens.${field} in Pack ${pack} 1 to ${String(lensLineLimit)} one-line strings.`,
    );
  return { ok: true, value: [first, ...rest] };
}

function parseSource(raw: unknown, pack: string): LensParsed<LensSource> {
  if (!isObjectRecord(raw))
    return refuse(
      `Pack ${pack} lens.source is not an object`,
      `Give lens.source in Pack ${pack} "book", "author" and "line".`,
    );
  const unknown = unknownFieldOf(raw, sourceFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} lens.source has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${sourceFields.join(", ")} in lens.source of Pack ${pack}.`,
    );
  const book = parseLine(fieldOf(raw, "book"), pack, "lens.source.book");
  if (!book.ok) return book;
  const author = parseLine(fieldOf(raw, "author"), pack, "lens.source.author");
  if (!author.ok) return author;
  const line = parseLine(fieldOf(raw, "line"), pack, "lens.source.line");
  if (!line.ok) return line;
  return {
    ok: true,
    value: { book: book.value, author: author.value, line: line.value },
  };
}

function parseExample(
  raw: unknown,
  pack: string,
  where: string,
): LensParsed<LensExample> {
  if (!isObjectRecord(raw))
    return refuse(
      `Pack ${pack} ${where} is not an object`,
      `Give ${where} in Pack ${pack} "caption", "scene" and "why".`,
    );
  const unknown = unknownFieldOf(raw, exampleFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} ${where} has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${exampleFields.join(", ")} in ${where} of Pack ${pack}.`,
    );
  const caption = parseLine(fieldOf(raw, "caption"), pack, `${where}.caption`);
  if (!caption.ok) return caption;
  const scene = parseLine(fieldOf(raw, "scene"), pack, `${where}.scene`);
  if (!scene.ok) return scene;
  const why = parseLine(fieldOf(raw, "why"), pack, `${where}.why`);
  if (!why.ok) return why;
  return {
    ok: true,
    value: { caption: caption.value, scene: scene.value, why: why.value },
  };
}

function parseGoodExamples(
  raw: unknown,
  pack: string,
): LensParsed<readonly [LensExample, LensExample, LensExample]> {
  if (!Array.isArray(raw) || raw.length !== 3)
    return refuse(
      `Pack ${pack} lens.good must hold exactly 3 examples`,
      `Give lens.good in Pack ${pack} exactly 3 example objects.`,
    );
  const first = parseExample(raw[0], pack, "lens.good[0]");
  if (!first.ok) return first;
  const second = parseExample(raw[1], pack, "lens.good[1]");
  if (!second.ok) return second;
  const third = parseExample(raw[2], pack, "lens.good[2]");
  if (!third.ok) return third;
  return { ok: true, value: [first.value, second.value, third.value] };
}

function parseLensBase(raw: unknown, pack: string): LensParsed<LensBase> {
  const source = parseSource(fieldOf(raw, "source"), pack);
  if (!source.ok) return source;
  const incongruity = parseLine(
    fieldOf(raw, "incongruity"),
    pack,
    "lens.incongruity",
  );
  if (!incongruity.ok) return incongruity;
  const rules = parseLineList(fieldOf(raw, "rules"), pack, "rules");
  if (!rules.ok) return rules;
  const avoid = parseLineList(fieldOf(raw, "avoid"), pack, "avoid");
  if (!avoid.ok) return avoid;
  const good = parseGoodExamples(fieldOf(raw, "good"), pack);
  if (!good.ok) return good;
  const flat = parseExample(fieldOf(raw, "flat"), pack, "lens.flat");
  if (!flat.ok) return flat;
  return {
    ok: true,
    value: {
      source: source.value,
      incongruity: incongruity.value,
      rules: rules.value,
      avoid: avoid.value,
      good: good.value,
      flat: flat.value,
    },
  };
}

function parseDeliveryLens(
  raw: unknown,
  pack: string,
): LensParsed<DeliveryLens> {
  const unknown = unknownFieldOf(raw, deliveryFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} delivery lens has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${deliveryFields.join(", ")} in delivery lens of Pack ${pack}.`,
    );
  const wordLimit = fieldOf(raw, "wordLimit");
  if (
    typeof wordLimit !== "number" ||
    !Number.isSafeInteger(wordLimit) ||
    wordLimit < 1 ||
    wordLimit > lensWordLimitMax
  )
    return refuse(
      `Pack ${pack} lens.wordLimit must be a whole number from 1 to ${String(lensWordLimitMax)}`,
      `Set lens.wordLimit in Pack ${pack} to a whole number from 1 to ${String(lensWordLimitMax)}.`,
    );
  const base = parseLensBase(raw, pack);
  if (!base.ok) return base;
  return { ok: true, value: { slot: "delivery", ...base.value, wordLimit } };
}

function parseTrickLens(raw: unknown, pack: string): LensParsed<TrickLens> {
  const unknown = unknownFieldOf(raw, trickFields);
  if (unknown !== undefined)
    return refuse(
      `Pack ${pack} trick lens has unknown field ${refusedValueOf(unknown)}`,
      `Keep only ${trickFields.join(", ")} in trick lens of Pack ${pack}.`,
    );
  const rawConstraint = fieldOf(raw, "constraint");
  let constraint: string | null = null;
  if (rawConstraint !== undefined) {
    const parsed = parseLine(rawConstraint, pack, "lens.constraint");
    if (!parsed.ok) return parsed;
    constraint = parsed.value;
  }
  const base = parseLensBase(raw, pack);
  if (!base.ok) return base;
  return { ok: true, value: { slot: "trick", ...base.value, constraint } };
}

export function parseLens(raw: unknown, pack: string): LensParsed<Lens> {
  if (!isObjectRecord(raw))
    return refuse(
      `Pack ${pack} lens is not an object`,
      `Give Pack ${pack} a lens object with slot "delivery" or "trick".`,
    );
  const slot = fieldOf(raw, "slot");
  if (slot === "delivery") return parseDeliveryLens(raw, pack);
  if (slot === "trick") return parseTrickLens(raw, pack);
  return refuse(
    `Pack ${pack} lens.slot ${refusedValueOf(slot ?? null)} is not "delivery" or "trick"`,
    `Set lens.slot in Pack ${pack} to "delivery" or "trick".`,
  );
}

export function composeLenses(
  packs: readonly {
    readonly reference: `${string}@${number}`;
    readonly lens: Lens | null;
  }[],
): LensParsed<ComposedLenses> {
  let delivery: LensEntry<DeliveryLens> | null = null;
  let trick: LensEntry<TrickLens> | null = null;
  for (const pack of packs) {
    if (pack.lens === null) continue;
    switch (pack.lens.slot) {
      case "delivery":
        if (delivery !== null)
          return refuse(
            `Packs ${delivery.pack} and ${pack.reference} both provide a delivery Lens`,
            "Keep one delivery Lens Pack across the chosen Archetypes.",
          );
        delivery = { pack: pack.reference, lens: pack.lens };
        break;
      case "trick":
        if (trick !== null)
          return refuse(
            `Packs ${trick.pack} and ${pack.reference} both provide a trick Lens`,
            "Keep one trick Lens Pack across the chosen Archetypes.",
          );
        trick = { pack: pack.reference, lens: pack.lens };
        break;
      default: {
        const unhandled: never = pack.lens;
        return unhandled;
      }
    }
  }
  return { ok: true, value: { delivery, trick } };
}
