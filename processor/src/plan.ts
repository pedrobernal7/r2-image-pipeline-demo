export interface Variant {
  name: "main" | "thumb-800" | "thumb-400";
  width: number;
  height: number;
}

/**
 * Landscape (and square) images become 1920x1080, portrait images 1080x1920.
 * Thumbnails keep the same aspect ratio as the main image.
 */
export function planVariants(sourceWidth: number, sourceHeight: number): Variant[] {
  const [width, height] = sourceWidth >= sourceHeight ? [1920, 1080] : [1080, 1920];
  const thumb = (w: 400 | 800): Variant => ({
    name: `thumb-${w}`,
    width: w,
    height: Math.round((w * height) / width),
  });
  return [{ name: "main", width, height }, thumb(800), thumb(400)];
}

/** The full source key is kept so `a.jpg` and `a.png` never overwrite each other. */
export const outputKey = (sourceKey: string, name: string) => `${sourceKey}/${name}.webp`;
export const errorKey = (sourceKey: string) => `${sourceKey}/error.json`;

/** 5s, 10s, 20s... capped at 5 minutes. */
export const retryDelay = (attempts: number) => Math.min(300, 5 * 2 ** (attempts - 1));
