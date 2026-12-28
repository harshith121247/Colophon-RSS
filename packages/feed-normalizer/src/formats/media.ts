import type { RawEnclosure } from '../build';
import { NS, attr, childrenNamed, type XmlNode } from '../xml';

/** Wider than this is more than any screen here needs. */
const WIDEST = 1600;
/** Narrower than this is somebody's portrait or an icon. */
const NARROWEST = 100;

const isImage = (m: XmlNode) =>
  attr(m, 'medium')?.toLowerCase() === 'image' ||
  /^image\//i.test(attr(m, 'type') ?? '') ||
  (!attr(m, 'medium') &&
    !attr(m, 'type') &&
    /\.(?:jpe?g|png|webp|avif|gif)(?:$|\?)/i.test(attr(m, 'url') ?? ''));

/** WordPress adds the author's portrait to every article. */
const isPortrait = (url: string | null) => /^https?:\/\/[^/]*gravatar\.com\//i.test(url ?? '');

/**
 * Media RSS (`media:content`, `media:group`, `media:thumbnail`) of one entry: audio and video
 * as they are, and of its pictures only the best one, since feeds list the same photo in many
 * sizes. A thumbnail counts only when there is no full picture.
 */
export function mediaEnclosures(entry: XmlNode): RawEnclosure[] {
  const groups = childrenNamed(entry, 'group', NS.media);
  const contents = [entry, ...groups].flatMap((n) => childrenNamed(n, 'content', NS.media));
  const thumbnails = [entry, ...groups, ...contents].flatMap((n) =>
    childrenNamed(n, 'thumbnail', NS.media),
  );
  const width = (m: XmlNode) => Number(attr(m, 'width')) || 0;
  const best = (all: XmlNode[]) =>
    all
      .filter((m) => attr(m, 'url') && !isPortrait(attr(m, 'url')))
      .filter((m) => width(m) === 0 || width(m) >= NARROWEST)
      // Widest that isn't needlessly wide; feeds that give no width keep their own order.
      .sort((a, b) => Math.min(width(b), WIDEST) - Math.min(width(a), WIDEST))[0];
  const picture = best(contents.filter(isImage)) ?? best(thumbnails);
  return [
    ...contents
      .filter((m) => !isImage(m))
      .map((m) => ({
        url: attr(m, 'url'),
        mimeType: attr(m, 'type'),
        length: attr(m, 'fileSize'),
        duration: attr(m, 'duration'),
      })),
    ...(picture
      ? [
          {
            url: attr(picture, 'url'),
            mimeType: attr(picture, 'type') ?? 'image/*',
            length: attr(picture, 'fileSize'),
            duration: null,
          },
        ]
      : []),
  ];
}
