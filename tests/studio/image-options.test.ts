import { describe, expect, test } from "bun:test";
import {
  CustomSize,
  costOfUsage,
  GifFrameMilliseconds,
  IMAGE_TIERS,
  ImageCount,
  ImagePrompt,
  type ImageRequest,
  parseImageSource,
  partialImageCount,
  ReferenceImages,
  sizeStability,
} from "../../src/studio/image-options.ts";

const prompt = ImagePrompt.parse(
  "a small white bichon frise in a watercolour comic panel",
);
const four = ImageCount.parse(4);

describe("image options", () => {
  test("an A4 portrait page at 2480x3504 is refused for its pixel count", () => {
    expect(CustomSize.parse({ width: 2480, height: 3504 }).ok).toBe(false);
  });

  test("a 1664x2352 A4 page is experimental on 2.5 models and stable on 2.6", () => {
    const size = CustomSize.parse({ width: 1664, height: 2352 });
    if (!size.ok) throw new Error(size.reason);
    const custom = { kind: "custom", size: size.value } as const;
    expect(sizeStability("gpt-image-2.5-sunburst", custom)).toBe(
      "experimental",
    );
    expect(sizeStability("gpt-image-2.6-sunburst", custom)).toBe("stable");
  });

  test("edges off the 16-pixel grid, or wider than 3:1, are refused", () => {
    expect(CustomSize.parse({ width: 1000, height: 1024 }).ok).toBe(false);
    expect(CustomSize.parse({ width: 3840, height: 1024 }).ok).toBe(false);
  });

  test("a GIF frame must be 20 to 2000 milliseconds in steps of 10", () => {
    expect(GifFrameMilliseconds.parse(200).ok).toBe(true);
    expect(GifFrameMilliseconds.parse(2010).ok).toBe(false);
    expect(GifFrameMilliseconds.parse(25).ok).toBe(false);
  });

  test("image sources are told apart as file, https URL or data URL", () => {
    const kinds = [
      "file-abc123",
      "https://example.com/a.png",
      "data:image/png;base64,AAAA",
      "http://x",
    ].map((value) => {
      const source = parseImageSource(value);
      return source.ok ? source.value.kind : "refused";
    });
    expect(kinds).toEqual(["file", "url", "data-url", "refused"]);
  });

  test("more than 16 reference images are refused", () => {
    const image = parseImageSource("file-abc123");
    if (!image.ok) throw new Error(image.reason);
    const many = Array.from({ length: 17 }, () => ({
      image: image.value,
      role: "style" as const,
    }));
    expect(ReferenceImages.of(many).ok).toBe(false);
  });

  test("every tier uses a 2.6 model", () => {
    expect(
      Object.values(IMAGE_TIERS).every((tier) =>
        tier.model.startsWith("gpt-image-2.6-"),
      ),
    ).toBe(true);
  });

  test("a still request streams its partials and an animation streams none", () => {
    if (!prompt.ok || !four.ok) throw new Error("fixture did not parse");
    const shared = {
      prompt: prompt.value,
      size: { kind: "auto" },
      quality: IMAGE_TIERS.draft.quality,
      complexity: "model-default",
      moderation: "auto",
      references: ReferenceImages.none(),
      attribution: { kind: "anonymous" },
    } as const;
    const still: ImageRequest = {
      ...shared,
      kind: "still",
      model: IMAGE_TIERS.draft.model,
      output: { format: "png", background: "transparent" },
      count: four.value,
      streaming: { kind: "with-partials", partials: 2 },
      edit: { kind: "new-image" },
    };
    const animation: ImageRequest = {
      ...shared,
      kind: "animation",
      model: "gpt-image-2.6-sunburst",
      output: { format: "svg" },
    };
    expect(partialImageCount(still)).toBe(2);
    expect(partialImageCount(animation)).toBe(0);
  });

  test("token usage is priced exactly in microdollars", () => {
    const cost = costOfUsage({
      imageInputTokens: 1000,
      textInputTokens: 200,
      imageOutputTokens: 4000,
    });
    expect(cost.microdollars).toBe(8000 + 1000 + 120_000);
  });
});
