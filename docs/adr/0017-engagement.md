# ADR 0017: Saved articles that come back, and tidying up feeds

**Status:** accepted (2026-12-24); the plan and the schema were approved by the owner.

## Context

Two things pile up in a reader: articles saved and forgotten, and feeds followed and never read.
Phase 9 deals with both, using the event log that has existed since Phase 1.

## Decision

### Saved articles come back

- **Every saved article returns**, not only unread ones as the roadmap first said. Opening an
  article marks it read, so anything saved while reading it would never have come back.
- It returns after 3 days, a week and 3 weeks (`RETURN_STEPS`; readers can choose sooner, later
  or never). Keeping it sets the next date. The third time asks whether it is still wanted; after
  that it stays in Saved and is not brought up again. Letting go is simply unsaving.
- **Opening one counts as keeping it**, from wherever it is opened: it has had its other look.
- Articles saved before this existed, or while it was off, get dates from an hourly sweep:
  3 a day per reader, the latest first, so nobody is met by a pile.
- "Worth another look" is the view `due`, compiled by the query language like every list.

### Which feeds are really read

- **Opened means opened.** Marking as read says nothing about interest, so opening an article
  writes its own event, `entry.opened`, also when the article was read already. Its source is
  `view`: it changes no state and undo never stops at it. The migration copied earlier
  single-article reads as openings, so existing readers don't start from zero.
- **Counted once a night** into `subscription_stats`: received, opened and starred over 90 days.
  Feeds are counted once and shared by their followers. The table can be rebuilt at any time.
- **A feed is suggested** when it has been followed for 30 days, sent at least 10 articles, has no
  starred ones, and fewer than 1 in 50 were opened; or when it stopped working.
- **Not when the reader was away:** someone who opened fewer than 5 articles in all gets no
  suggestions, because that says nothing about one feed.
- "Keep it" (`subscriptions.tidy_snoozed_until`) hides a suggestion for 90 days, and moving a feed
  from the page keeps it too. Both can be undone.
- Suggestions wait on their page. There are no badges or pop-ups.

## Consequences

- Each opening adds one row to `user_events`, which is partitioned by month.
- Numbers can be a day old. The page says when they were counted.
- Stopping a feed deletes its numbers; undoing that brings them back at the next nightly count.
