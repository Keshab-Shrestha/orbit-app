// Pure helpers for the picture behind the app. No React, no DOM.
import {
  MAX_BACKGROUND_IMAGE_BLUR,
  MAX_BACKGROUND_IMAGE_DIM,
  MIN_BACKGROUND_IMAGE_BLUR,
  MIN_BACKGROUND_IMAGE_DIM,
} from "@orbit/contracts/settings";

export { backgroundImageUrl } from "../orbit/api/backgroundsTypes";

const clampInt = (value: number, min: number, max: number): number =>
  Number.isFinite(value) ? Math.min(max, Math.max(min, Math.round(value))) : min;

export const clampDim = (value: number): number =>
  clampInt(value, MIN_BACKGROUND_IMAGE_DIM, MAX_BACKGROUND_IMAGE_DIM);

export const clampBlur = (value: number): number =>
  clampInt(value, MIN_BACKGROUND_IMAGE_BLUR, MAX_BACKGROUND_IMAGE_BLUR);

/** The theme background over the picture, so text contrast follows the theme. */
export const scrimColor = (dim: number): string =>
  `color-mix(in srgb, var(--background) ${clampDim(dim)}%, transparent)`;

/** A blurred image is scaled a little so its soft edges fall outside the window. */
export const imageScale = (blur: number): number => (clampBlur(blur) > 0 ? 1.05 : 1);

export const imageFilter = (blur: number): string | undefined => {
  const px = clampBlur(blur);
  return px > 0 ? `blur(${px}px)` : undefined;
};
