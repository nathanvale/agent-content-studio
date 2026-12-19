// Interface: options for OpenAI's GPT image models, taken from OpenAI's image generation guide, Images API reference and pricing page as read on 19 December 2026. One request type per model family, so a setting a model cannot honour fails to compile.

export type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

const refuse = (
  reason: string,
): { readonly ok: false; readonly reason: string } => ({
  ok: false,
  reason,
});

const isWholeIn = (value: number, min: number, max: number): boolean =>
  Number.isInteger(value) && value >= min && value <= max;

export const IMAGE_MODELS = [
  "gpt-image-2",
  "gpt-image-2.5-flare",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
] as const;
export type ImageModel = (typeof IMAGE_MODELS)[number];
export type CodexImageModel = "gpt-image-2";
export type FrontierImageModel = Exclude<ImageModel, CodexImageModel>;
export type AnimatedImageModel =
  | "gpt-image-2.6-flare"
  | "gpt-image-2.6-sunburst";
export type ExperimentalLargeSizeModel =
  | "gpt-image-2.5-flare"
  | "gpt-image-2.5-sunburst";

export type CodexQuality = "auto" | "low" | "medium" | "high";
export type FrontierQuality = CodexQuality | "xhigh" | "max";
export type Complexity = "low" | "medium" | "high";
export type Moderation = "auto" | "low";

export class PixelEdge {
  readonly pixels: number;
  private constructor(pixels: number) {
    this.pixels = pixels;
  }
  static parse(value: unknown): Parsed<PixelEdge> {
    return typeof value === "number" &&
      isWholeIn(value, 16, 3840) &&
      value % 16 === 0
      ? { ok: true, value: new PixelEdge(value) }
      : refuse("an edge is a multiple of 16 pixels, up to 3840");
  }
}

export class ImageCount {
  readonly images: number;
  private constructor(images: number) {
    this.images = images;
  }
  static parse(value: unknown): Parsed<ImageCount> {
    return typeof value === "number" && isWholeIn(value, 1, 10)
      ? { ok: true, value: new ImageCount(value) }
      : refuse("a request returns 1 to 10 images");
  }
}

export class CompressionPercent {
  readonly percent: number;
  private constructor(percent: number) {
    this.percent = percent;
  }
  static parse(value: unknown): Parsed<CompressionPercent> {
    return typeof value === "number" && isWholeIn(value, 0, 100)
      ? { ok: true, value: new CompressionPercent(value) }
      : refuse("compression is a whole percent from 0 to 100");
  }
}

export class GifFrameCount {
  readonly frames: number;
  private constructor(frames: number) {
    this.frames = frames;
  }
  static parse(value: unknown): Parsed<GifFrameCount> {
    return typeof value === "number" && isWholeIn(value, 2, 16)
      ? { ok: true, value: new GifFrameCount(value) }
      : refuse("an animated GIF has 2 to 16 frames");
  }
}

export class GifFrameMilliseconds {
  readonly milliseconds: number;
  private constructor(milliseconds: number) {
    this.milliseconds = milliseconds;
  }
  static parse(value: unknown): Parsed<GifFrameMilliseconds> {
    return typeof value === "number" &&
      isWholeIn(value, 20, Number.MAX_SAFE_INTEGER)
      ? { ok: true, value: new GifFrameMilliseconds(value) }
      : refuse("a GIF frame lasts at least 20 milliseconds");
  }
}

export class ImagePrompt {
  readonly text: string;
  private constructor(text: string) {
    this.text = text;
  }
  static parse(value: unknown): Parsed<ImagePrompt> {
    return typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= 32_000
      ? { ok: true, value: new ImagePrompt(value) }
      : refuse("a prompt has 1 to 32,000 characters");
  }
}

export class ImageReferenceId {
  readonly reference: string;
  private constructor(reference: string) {
    this.reference = reference;
  }
  static parse(value: unknown): Parsed<ImageReferenceId> {
    return typeof value === "string" &&
      /^(file-|https:\/\/|data:image\/)/u.test(value)
      ? { ok: true, value: new ImageReferenceId(value) }
      : refuse(
          "a reference image is a Files API ID, an https URL or an image data URL",
        );
  }
}

export class Usd {
  readonly dollars: number;
  private constructor(dollars: number) {
    this.dollars = dollars;
  }
  static of(dollars: number): Parsed<Usd> {
    return Number.isFinite(dollars) && dollars >= 0
      ? { ok: true, value: new Usd(dollars) }
      : refuse("a price is a finite, non-negative dollar amount");
  }
}

export const PRESET_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;
export type PresetSize = (typeof PRESET_SIZES)[number];

export type ImageSize =
  | { readonly kind: "auto" }
  | { readonly kind: "preset"; readonly size: PresetSize }
  | {
      readonly kind: "custom";
      readonly width: PixelEdge;
      readonly height: PixelEdge;
    };

const PIXEL_FLOOR = 655_360;
const PIXEL_CEILING = 8_294_400;
const STABLE_PIXEL_CEILING_ON_2_5 = 2560 * 1440;

export function parseCustomSize(
  width: unknown,
  height: unknown,
): Parsed<ImageSize> {
  const w = PixelEdge.parse(width);
  if (!w.ok) return refuse(`width: ${w.reason}`);
  const h = PixelEdge.parse(height);
  if (!h.ok) return refuse(`height: ${h.reason}`);
  const pixels = w.value.pixels * h.value.pixels;
  if (pixels < PIXEL_FLOOR || pixels > PIXEL_CEILING) {
    return refuse("a custom size has 655,360 to 8,294,400 pixels");
  }
  const long = Math.max(w.value.pixels, h.value.pixels);
  const short = Math.min(w.value.pixels, h.value.pixels);
  if (long > 3 * short) return refuse("a custom size is between 1:3 and 3:1");
  return {
    ok: true,
    value: { kind: "custom", width: w.value, height: h.value },
  };
}

export type SizeStability = "stable" | "experimental";

export function sizeStability(
  model: ImageModel,
  size: ImageSize,
): SizeStability {
  const largeOn25 =
    size.kind === "custom" &&
    (model === "gpt-image-2.5-flare" || model === "gpt-image-2.5-sunburst") &&
    size.width.pixels * size.height.pixels > STABLE_PIXEL_CEILING_ON_2_5;
  return largeOn25 ? "experimental" : "stable";
}

export type Background = "auto" | "opaque" | "transparent";

export type StillOutput =
  | { readonly format: "png"; readonly background: Background }
  | {
      readonly format: "webp";
      readonly background: Background;
      readonly compression: CompressionPercent;
    }
  | {
      readonly format: "jpeg";
      readonly background: "auto" | "opaque";
      readonly compression: CompressionPercent;
    };

export type AnimatedOutput =
  | { readonly format: "svg" }
  | {
      readonly format: "gif";
      readonly frames: GifFrameCount;
      readonly frameLength: GifFrameMilliseconds;
    };

export type Streaming =
  | { readonly kind: "final-only" }
  | { readonly kind: "with-partials"; readonly partials: 1 | 2 | 3 };

export type ReferenceRole =
  | "style"
  | "layout"
  | "frame"
  | "typography"
  | "outfit"
  | "expression";

export type ReferenceImage = {
  readonly image: ImageReferenceId;
  readonly role: ReferenceRole;
};

export type MaskEdit = {
  readonly kind: "mask";
  readonly mask: ImageReferenceId;
};
export type MarkupEdit = {
  readonly kind: "markup";
  readonly markup: ImageReferenceId;
};
export type NewImage = { readonly kind: "new-image" };

type SharedOptions = {
  readonly prompt: ImagePrompt;
  readonly size: ImageSize;
  readonly moderation: Moderation;
  readonly streaming: Streaming;
  readonly references: readonly ReferenceImage[];
};

export type CodexImageRequest = SharedOptions & {
  readonly model: CodexImageModel;
  readonly quality: CodexQuality;
  readonly output: StillOutput;
  readonly count: ImageCount;
  readonly edit: NewImage | MaskEdit;
};

export type FrontierStillRequest = SharedOptions & {
  readonly model: FrontierImageModel;
  readonly quality: FrontierQuality;
  readonly complexity: Complexity;
  readonly output: StillOutput;
  readonly count: ImageCount;
  readonly edit: NewImage | MaskEdit | MarkupEdit;
};

export type AnimatedRequest = SharedOptions & {
  readonly model: AnimatedImageModel;
  readonly quality: FrontierQuality;
  readonly complexity: Complexity;
  readonly output: AnimatedOutput;
  readonly edit: NewImage;
};

export type ImageRequest =
  | CodexImageRequest
  | FrontierStillRequest
  | AnimatedRequest;

export type ImageTier = "draft" | "standard" | "final" | "premium";

export type TierChoice = {
  readonly model: ImageModel;
  readonly quality: FrontierQuality;
};

export const IMAGE_TIERS = {
  draft: { model: "gpt-image-2", quality: "low" },
  standard: { model: "gpt-image-2", quality: "medium" },
  final: { model: "gpt-image-2", quality: "high" },
  premium: { model: "gpt-image-2.5-sunburst", quality: "xhigh" },
} as const satisfies Record<ImageTier, TierChoice>;

type PricedQuality = Exclude<CodexQuality, "auto">;

const GPT_IMAGE_2_DOLLARS_PER_IMAGE = {
  low: { "1024x1024": 0.006, "1536x1024": 0.005, "1024x1536": 0.005 },
  medium: { "1024x1024": 0.053, "1536x1024": 0.041, "1024x1536": 0.041 },
  high: { "1024x1024": 0.211, "1536x1024": 0.165, "1024x1536": 0.165 },
} as const satisfies Record<PricedQuality, Record<PresetSize, number>>;

export type PriceEstimate =
  | { readonly kind: "published"; readonly perImage: Usd; readonly total: Usd }
  | { readonly kind: "unpublished"; readonly reason: string };

function codexImagePrice(request: CodexImageRequest): PriceEstimate {
  if (request.quality === "auto" || request.size.kind !== "preset") {
    return {
      kind: "unpublished",
      reason:
        "OpenAI publishes prices only for a set quality and a preset size",
    };
  }
  const dollars =
    GPT_IMAGE_2_DOLLARS_PER_IMAGE[request.quality][request.size.size];
  const perImage = Usd.of(dollars);
  const total = Usd.of(dollars * request.count.images);
  return perImage.ok && total.ok
    ? { kind: "published", perImage: perImage.value, total: total.value }
    : {
        kind: "unpublished",
        reason: "the price table holds an invalid amount",
      };
}

export function estimatePrice(request: ImageRequest): PriceEstimate {
  switch (request.model) {
    case "gpt-image-2":
      return codexImagePrice(request);
    case "gpt-image-2.5-flare":
    case "gpt-image-2.5-sunburst":
    case "gpt-image-2.6-flare":
    case "gpt-image-2.6-sunburst":
      return {
        kind: "unpublished",
        reason:
          "billed by tokens at $30 per million output tokens; measure before use",
      };
    default: {
      const unhandled: never = request;
      return unhandled;
    }
  }
}
