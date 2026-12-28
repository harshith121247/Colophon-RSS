# ADR 0015: Websites to pick from, by topic

**Status:** accepted (2026-12-23)

## Context

Starting meant pasting a website's address. The owner tried it and found that too hard: people
come to a reader to be shown what there is.

## Decision

- **A hand-picked list in code** (`packages/contracts/src/catalog.ts`): topics, and for each
  website a name, a few plain words and its feed address. Changes are reviewed like any other.
- **The server fetches all of them, followed or not** (`keep-catalog-ready`, then the normal
  scheduler: once a day while nobody follows). Picking one shows articles at once, the topic
  cards have a recent photo, and icons are ready.
- **55 topics in groups** (`TOPIC_GROUPS`: Everyday, Industries, Skills, Fun), four of them large
  cards. The groups only arrange the page; ids and folders don't depend on them.
- **It cleans itself.** A website that is gone, never worked, or keeps failing is not offered.
- **Following a feed nobody followed makes it due at once**, for every way of following.
- **Many at once is one action**: `followMany` checks the reader's limit first, reuses folders of
  the same name, and one undo takes everything back.
- **Photos** come from a feed's own articles: in the text, in the summary, or attached beside it
  (`media:content`, `media:thumbnail`; only the best size is kept, as an `image/*` enclosure).
  Four free photos ship with the app for when there is none, so a card is never blank.
- **Search understands everyday words** (`reader/match.ts`): other forms of a word, longer ones
  (aeroplanes for planes) and typing mistakes, over the words listed per topic in `TOPIC_WORDS`.
  Looser matching is used only when stricter finds nothing. Because no list is ever complete, it
  also looks for the word in the titles and summaries of each website's latest 60 articles
  (`feedsWritingAbout`), which finds names and things no topic mentions.
- **Any other word** is offered as feeds that exist for everything: Google News, a Medium
  tag, Hacker News. They are plain feed addresses followed the usual way.
- Picks are sent as ids, never addresses, so this route needs no address lookup or its limit.

## Consequences

- About 280 extra feeds are fetched daily, a small share of the 10k–25k planned for.
- On a brand-new server, photos and icons appear after the first few minutes.
- Checked before launch (ADR 0018): Reddit ended its feeds and was taken out; Google News allows
  personal, non-commercial use.
- Feeds that readers added themselves are never suggested to others: some are private links.
