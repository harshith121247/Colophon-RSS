import type { Picture } from '@colophon/core';

/** An article's picture as one address of ours: from its text, else the one its feed attached. */
export const pictureSigner =
  (signImage: (url: string) => string | null) =>
  ({ image, attachedImage }: Picture): string | null =>
    image ?? (attachedImage === null ? null : signImage(attachedImage));
