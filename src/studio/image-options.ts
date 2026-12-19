// Interface: options for OpenAI's GPT Image 2.5 and 2.6 models (Flare and Sunburst), from OpenAI's image generation guide, Images API reference and pricing page as read on 19 December 2026. gpt-image-2 is deprecated and shuts down on 10 February 2027, so it has no request type here. A setting a model or format cannot honour fails to compile.

export type Parsed<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

const refuse = (
  reason: string,
): { readonly ok: false; readonly reason: string } => ({
  ok: false,
  reason,
});

const isWholeIn = (
  value: number,
  range: { readonly min: number; readonly max: number },
): boolean =>
  Number.isInteger(value) && value >= range.min && value <= range.max;

export const IMAGE_MODELS = [
  "gpt-image-2.5-flare",
  "gpt-image-2.5-flare-2026-09-08",
  "gpt-image-2.5-sunburst",
  "gpt-image-2.5-sunburst-2026-09-08",
  "gpt-image-2.6-flare",
  "gpt-image-2.6-sunburst",
] as const;
export type ImageModel = (typeof IMAGE_MODELS)[number];
export type AnimationModel = Extract<ImageModel, `gpt-image-2.6-${string}`>;

export type Quality = "auto" | "low" | "medium" | "high" | "xhigh" | "max";
export type Complexity = "model-default" | "low" | "medium" | "high";
export type Moderation = "auto" | "low";

export class PixelEdge {
  declare private readonly brand: "PixelEdge";
  readonly pixels: number;
  private constructor(pixels: number) {
    this.pixels = pixels;
  }
  static parse(value: unknown): Parsed<PixelEdge> {
    return typeof value === "number" &&
      isWholeIn(value, { min: 16, max: 3840 }) &&
      value % 16 === 0
      ? { ok: true, value: new PixelEdge(value) }
      : refuse("an edge is a multiple of 16 pixels, up to 3840");
  }
}

const PIXEL_FLOOR = 655_360;
const PIXEL_CEILING = 8_294_400;

export class CustomSize {
  declare private readonly brand: "CustomSize";
  readonly width: PixelEdge;
  readonly height: PixelEdge;
  readonly area: number;
  private constructor(width: PixelEdge, height: PixelEdge) {
    this.width = width;
    this.height = height;
    this.area = width.pixels * height.pixels;
  }
  static parse(input: {
    readonly width: unknown;
    readonly height: unknown;
  }): Parsed<CustomSize> {
    const width = PixelEdge.parse(input.width);
    if (!width.ok) return refuse(`width: ${width.reason}`);
    const height = PixelEdge.parse(input.height);
    if (!height.ok) return refuse(`height: ${height.reason}`);
    const size = new CustomSize(width.value, height.value);
    if (size.area < PIXEL_FLOOR || size.area > PIXEL_CEILING) {
      return refuse("a custom size has 655,360 to 8,294,400 pixels");
    }
    const long = Math.max(width.value.pixels, height.value.pixels);
    const short = Math.min(width.value.pixels, height.value.pixels);
    return long > 3 * short
      ? refuse("a custom size is between 1:3 and 3:1")
      : { ok: true, value: size };
  }
}

export class ImageCount {
  declare private readonly brand: "ImageCount";
  readonly images: number;
  private constructor(images: number) {
    this.images = images;
  }
  static parse(value: unknown): Parsed<ImageCount> {
    return typeof value === "number" && isWholeIn(value, { min: 1, max: 10 })
      ? { ok: true, value: new ImageCount(value) }
      : refuse("a request returns 1 to 10 images");
  }
}

export class CompressionPercent {
  declare private readonly brand: "CompressionPercent";
  readonly percent: number;
  private constructor(percent: number) {
    this.percent = percent;
  }
  static parse(value: unknown): Parsed<CompressionPercent> {
    return typeof value === "number" && isWholeIn(value, { min: 0, max: 100 })
      ? { ok: true, value: new CompressionPercent(value) }
      : refuse("compression is a whole percent from 0 to 100");
  }
}

export class GifFrameCount {
  declare private readonly brand: "GifFrameCount";
  readonly frames: number;
  private constructor(frames: number) {
    this.frames = frames;
  }
  static parse(value: unknown): Parsed<GifFrameCount> {
    return typeof value === "number" && isWholeIn(value, { min: 2, max: 16 })
      ? { ok: true, value: new GifFrameCount(value) }
      : refuse("an animated GIF has 2 to 16 frames");
  }
}

export class GifFrameMilliseconds {
  declare private readonly brand: "GifFrameMilliseconds";
  readonly milliseconds: number;
  private constructor(milliseconds: number) {
    this.milliseconds = milliseconds;
  }
  static parse(value: unknown): Parsed<GifFrameMilliseconds> {
    return typeof value === "number" &&
      isWholeIn(value, { min: 20, max: 2000 }) &&
      value % 10 === 0
      ? { ok: true, value: new GifFrameMilliseconds(value) }
      : refuse("a GIF frame lasts 20 to 2000 milliseconds, in steps of 10");
  }
}

export class ImagePrompt {
  declare private readonly brand: "ImagePrompt";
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

export class SafetyIdentifier {
  declare private readonly brand: "SafetyIdentifier";
  readonly id: string;
  private constructor(id: string) {
    this.id = id;
  }
  static parse(value: unknown): Parsed<SafetyIdentifier> {
    return typeof value === "string" && value.length > 0 && value.length <= 128
      ? { ok: true, value: new SafetyIdentifier(value) }
      : refuse("a safety identifier has 1 to 128 characters");
  }
}

export class FileId {
  declare private readonly brand: "FileId";
  readonly id: string;
  private constructor(id: string) {
    this.id = id;
  }
  static parse(value: unknown): Parsed<FileId> {
    return typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/u.test(value)
      ? { ok: true, value: new FileId(value) }
      : refuse(
          "a Files API ID is 1 to 128 letters, digits, dashes or underscores",
        );
  }
}

export type ImageSource =
  | { readonly kind: "file"; readonly file: FileId }
  | { readonly kind: "url"; readonly url: URL }
  | { readonly kind: "data-url"; readonly url: URL };

export function parseImageSource(value: unknown): Parsed<ImageSource> {
  if (typeof value !== "string") return refuse("an image source is text");
  if (!URL.canParse(value)) {
    const file = FileId.parse(value);
    return file.ok
      ? { ok: true, value: { kind: "file", file: file.value } }
      : file;
  }
  const url = new URL(value);
  if (url.protocol === "https:" && url.hostname.length > 0) {
    return { ok: true, value: { kind: "url", url } };
  }
  return url.protocol === "data:" && url.pathname.startsWith("image/")
    ? { ok: true, value: { kind: "data-url", url } }
    : refuse("an image URL is https or an image data URL");
}

export const PRESET_SIZES = ["1024x1024", "1536x1024", "1024x1536"] as const;
export type PresetSize = (typeof PRESET_SIZES)[number];

export type ImageSize =
  | { readonly kind: "auto" }
  | { readonly kind: "preset"; readonly size: PresetSize }
  | { readonly kind: "custom"; readonly size: CustomSize };

export type SizeStability = "stable" | "experimental";

const LARGE_CUSTOM_SIZES = {
  "gpt-image-2.5-flare": "experimental",
  "gpt-image-2.5-flare-2026-09-08": "experimental",
  "gpt-image-2.5-sunburst": "experimental",
  "gpt-image-2.5-sunburst-2026-09-08": "experimental",
  "gpt-image-2.6-flare": "stable",
  "gpt-image-2.6-sunburst": "stable",
} as const satisfies Record<ImageModel, SizeStability>;

const STABLE_AREA_ON_2_5 = 2560 * 1440;

export function sizeStability(
  model: ImageModel,
  size: ImageSize,
): SizeStability {
  return size.kind === "custom" && size.size.area > STABLE_AREA_ON_2_5
    ? LARGE_CUSTOM_SIZES[model]
    : "stable";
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

export type AnimationOutput =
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
  readonly image: ImageSource;
  readonly role: ReferenceRole;
};

export class ReferenceImages {
  declare private readonly brand: "ReferenceImages";
  readonly images: readonly ReferenceImage[];
  private constructor(images: readonly ReferenceImage[]) {
    this.images = images;
  }
  static none(): ReferenceImages {
    return new ReferenceImages([]);
  }
  static of(images: readonly ReferenceImage[]): Parsed<ReferenceImages> {
    return images.length <= 16
      ? { ok: true, value: new ReferenceImages(images) }
      : refuse("a request takes at most 16 reference images");
  }
}

export type StillEdit =
  | { readonly kind: "new-image" }
  | {
      readonly kind: "mask";
      readonly source: ImageSource;
      readonly mask: ImageSource;
    }
  | {
      readonly kind: "markup";
      readonly source: ImageSource;
      readonly markup: ImageSource;
    };

export type Attribution =
  | { readonly kind: "anonymous" }
  | { readonly kind: "safety-identifier"; readonly id: SafetyIdentifier };

type SharedOptions = {
  readonly prompt: ImagePrompt;
  readonly size: ImageSize;
  readonly quality: Quality;
  readonly complexity: Complexity;
  readonly moderation: Moderation;
  readonly references: ReferenceImages;
  readonly attribution: Attribution;
};

export type StillRequest = SharedOptions & {
  readonly kind: "still";
  readonly model: ImageModel;
  readonly output: StillOutput;
  readonly count: ImageCount;
  readonly streaming: Streaming;
  readonly edit: StillEdit;
};

export type AnimationRequest = SharedOptions & {
  readonly kind: "animation";
  readonly model: AnimationModel;
  readonly output: AnimationOutput;
};

export type ImageRequest = StillRequest | AnimationRequest;

export type ImageTier = "draft" | "standard" | "final" | "premium";

export const IMAGE_TIERS = {
  draft: { model: "gpt-image-2.6-flare", quality: "low" },
  standard: { model: "gpt-image-2.6-flare", quality: "medium" },
  final: { model: "gpt-image-2.6-sunburst", quality: "high" },
  premium: { model: "gpt-image-2.6-sunburst", quality: "xhigh" },
} as const satisfies Record<
  ImageTier,
  { readonly model: ImageModel; readonly quality: Quality }
>;

export class Usd {
  declare private readonly brand: "Usd";
  readonly microdollars: number;
  private constructor(microdollars: number) {
    this.microdollars = microdollars;
  }
  static fromMicrodollars(microdollars: number): Usd {
    return new Usd(Math.round(microdollars));
  }
  plus(other: Usd): Usd {
    return new Usd(this.microdollars + other.microdollars);
  }
}

export type TokenUsage = {
  readonly imageInputTokens: number;
  readonly textInputTokens: number;
  readonly imageOutputTokens: number;
};

const MICRODOLLARS_PER_TOKEN = {
  imageInput: 8,
  textInput: 5,
  imageOutput: 30,
} as const;

export const PARTIAL_IMAGE_OUTPUT_TOKENS = 100;

export function costOfUsage(usage: TokenUsage): Usd {
  return Usd.fromMicrodollars(
    usage.imageInputTokens * MICRODOLLARS_PER_TOKEN.imageInput +
      usage.textInputTokens * MICRODOLLARS_PER_TOKEN.textInput +
      usage.imageOutputTokens * MICRODOLLARS_PER_TOKEN.imageOutput,
  );
}

export function partialImageCount(request: ImageRequest): number {
  switch (request.kind) {
    case "still":
      return request.streaming.kind === "with-partials"
        ? request.streaming.partials
        : 0;
    case "animation":
      return 0;
    default: {
      const unhandled: never = request;
      return unhandled;
    }
  }
}
