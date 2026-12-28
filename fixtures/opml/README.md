# OPML fixtures

Handmade files that copy the quirks of real exports (structure only; the feeds are
placeholders). Each one is read by `packages/feed-normalizer/src/opml.test.ts`.

| File               | Mimics                                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `feedly.opml`      | Feedly: folders one level deep, `title` and `text` both set, `type="rss"`                                                                                                                                                                  |
| `inoreader.opml`   | Inoreader: folders, plus feeds at the top level                                                                                                                                                                                            |
| `netnewswire.opml` | NetNewsWire: `text` only, no `title`                                                                                                                                                                                                       |
| `podcasts.opml`    | Podcast apps: `type="rss"` with the address in `url`                                                                                                                                                                                       |
| `messy.opml`       | Everything at once: byte-order mark, lower-case attributes, folders in `category`, sites with no feed address, deep nesting, entities, duplicates, an empty folder, a stray DOCTYPE with an entity that must not expand, and unclosed tags |
