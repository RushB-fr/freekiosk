/**
 * The default image duration of the Media Player, as typed in the settings.
 *
 * 0 is a value: the image stays on screen with no end (a single image, or a live MJPEG stream that
 * the player would otherwise load again every time the duration runs out, #230). Otherwise 1 to
 * 3600 seconds. What is not a number is the usual 10 seconds.
 */
export const MEDIA_IMAGE_DURATION_DEFAULT = 10;
export const MEDIA_IMAGE_DURATION_MAX = 3600;

export function parseMediaImageDuration(raw: string): number {
  const seconds = parseInt(raw, 10);
  if (Number.isNaN(seconds)) return MEDIA_IMAGE_DURATION_DEFAULT;
  return Math.max(0, Math.min(MEDIA_IMAGE_DURATION_MAX, seconds));
}
