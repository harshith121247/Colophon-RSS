# ADR 0016: Explore, and articles open to everybody

**Status:** accepted (2026-12-24)

## Context

The owner asked for a page of new articles from websites a reader does not follow and hasn't
seen. Until now an article could only be opened by someone who follows its feed, or kept it.

## Decision

- **Only the catalog's websites** (ADR 0015) are explored. Their feeds are _open_: any signed-in
  reader may list, open, star and save their articles. Every other feed stays closed to those
  who don't follow it, because a feed added by a reader may be a private link.
- The API works out the open feeds (`apps/api/src/offers.ts`) and passes their ids to core.
  `getEntry`, `markRead`, `markUnread`, `setStarred` and `setSaved` take them as a last argument
  that is empty by default, so forgetting it closes access rather than opening it.
- **`exploreEntries` is its own query**, not a view of the search language: a view is about what
  a reader follows, and this is everything else. It takes each website's newest 12 articles from
  the last 30 days, leaves out what the reader opened, starred or saved, and goes round the
  websites in turns so a busy news site can't crowd out a weekly blog.
- **One page of up to 150, with no unread count**: it is for browsing, never something to finish.
- An explored article is unread until opened. Opening records an ordinary `entry.read` event
  whose `subscriptionId` is null, so undo works the same.
- Pages of feeds nobody follows are visited for their full text and photo only while they are
  under a week old, and no copy of the page is stored.

## Consequences

- Starring or saving makes an article the reader's own, also when the website later leaves the
  catalog. Unstarring works for feeds one no longer follows, which used to fail.
- Websites nobody follows are fetched about once a day, so Explore can be up to a day behind.
- Nothing here learns from what a reader opens. Suggestions based on interest would be a new
  decision.
