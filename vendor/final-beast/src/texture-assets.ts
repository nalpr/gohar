import { Data, Effect, RcMap, type Scope } from "effect";
import { FillPattern, ImageSource, Sprite, Texture, type SpriteOptions } from "pixi.js";

export class TextureUnavailable extends Data.TaggedError("TextureUnavailable")<{
  readonly url: string;
  readonly cause: unknown;
}> {}

type Sampling = "image" | "repeat";
type Load = (
  url: string,
  sampling: Sampling,
) => Effect.Effect<Texture, TextureUnavailable, Scope.Scope>;

const loadImage: Load = (url, sampling) =>
  Effect.gen(function* () {
    const failed = (cause: unknown) => new TextureUnavailable({ url, cause });
    const blob = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`Image fetch returned ${response.status}`);
        return response.blob();
      },
      catch: failed,
    });
    const image = yield* Effect.acquireUseRelease(
      Effect.sync(() => URL.createObjectURL(blob)),
      (objectUrl) =>
        Effect.tryPromise({
          try: async () => {
            const image = new Image();
            image.src = objectUrl;
            await image.decode();
            return image;
          },
          catch: failed,
        }),
      (objectUrl) => Effect.sync(() => URL.revokeObjectURL(objectUrl)),
    );
    return yield* Effect.acquireRelease(
      Effect.try({
        try: () =>
          new Texture({
            source: new ImageSource({
              resource: image,
              addressMode: sampling === "repeat" ? "repeat" : "clamp-to-edge",
            }),
          }),
        catch: failed,
      }),
      (texture) => Effect.sync(() => texture.destroy(true)),
    );
  });

/** Image and pattern consumers never share a sampler or a destruction policy. */
export const makeTextureAssets = (load: Load = loadImage) =>
  Effect.gen(function* () {
    const images = yield* RcMap.make({ lookup: (url: string) => load(url, "image") });
    const repeats = yield* RcMap.make({ lookup: (url: string) => load(url, "repeat") });
    return {
      image: (url: string) => RcMap.get(images, url),
      pattern: (url: string) => RcMap.get(repeats, url),
    };
  });

export type TextureAssets = Effect.Success<ReturnType<typeof makeTextureAssets>>;

export const image = (texture: Texture, options: Omit<SpriteOptions, "texture"> = {}) =>
  new Sprite({ ...options, texture });

/** The resulting style borrows a repeat texture; its lease owns destruction. */
export const pattern = (texture: Texture) => new FillPattern({ texture, repetition: "repeat" });
