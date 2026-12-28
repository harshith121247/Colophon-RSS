# Colophon search language

One language for the search bar, smart folders, and the API's `q=` parameter. Every
search is checked when it is typed and turned into a safe, parameterized database query
that only ever sees the reader's own articles.

## Quick reference

| You type                                            | It finds                                                           |
| --------------------------------------------------- | ------------------------------------------------------------------ |
| `rust async`                                        | articles containing both words (anywhere: title, summary, body)    |
| `"type safety"`                                     | the exact phrase                                                   |
| `-java`                                             | leaves out articles containing "java"                              |
| `rust OR go`                                        | either word                                                        |
| `rust (async OR tokio)`                             | brackets group parts                                               |
| `feed:"Rust Weekly"`                                | one feed, by the name you see (your own name for it or the feed's) |
| `folder:Tech`                                       | a folder and its subfolders                                        |
| `tag:later`                                         | articles you tagged                                                |
| `is:unread` · `is:read` · `is:starred` · `is:saved` | your own state                                                     |
| `is:due`                                            | saved articles that are back for another look                      |
| `author:ada`                                        | author contains "ada"                                              |
| `title:release`                                     | title contains "release"                                           |
| `lang:en`                                           | language (also matches `en-GB`, `en-US`)                           |
| `domain:example.com`                                | articles from that site or its subdomains                          |
| `after:7d` · `before:2026-12-01`                    | published on or after / before                                     |
| `has:image` · `has:enclosure`                       | with a picture / with attached audio or video                      |
| `sort:relevant` · `sort:newest` · `sort:oldest`     | result order (newest first by default)                             |

Filter names ignore case (`Folder:Tech` works). Names and values with spaces go in quotes:
`folder:"Long reads"`. Inside quotes, write `\"` for a quote and `\\` for a backslash.

## Matching

- **Words** match whole words, ignoring accents (`cafe` finds "café") and, for English
  articles, word endings (`running` finds "run" and "runs").
- **Phrases** match the words next to each other, in order.
- **Names** (`feed:`, `folder:`, `tag:`) match the whole name, ignoring case. They are looked
  up each time the search runs, so a smart folder follows a renamed folder only if its search
  is edited to the new name.
- **Dates** use the article's publication date, or the time Colophon received it when the
  feed gives none. `2026-12-01` is that day in UTC. Spans count back from now: `h` hours,
  `d` days, `w` weeks, `m` months, `y` years.
- **Leaving out** (`-`) keeps articles that have no value at all: `-author:ada` still shows
  articles without an author.
- When a search with words finds nothing, Colophon tries once more, also accepting titles that
  resemble the words, so a small slip in a longer word (`editon`) still finds "edition". The
  result says so. Swapped letters in a very short word (`rsut`) are too different to match.

## Precedence

Parts next to each other must all match (an implicit AND; `AND` may also be written).
AND binds tighter than OR, so `a b OR c` means `(a b) OR c`. A minus applies to the part
right after it: a word, a phrase, a filter, or a bracketed group (`-(a OR b)`).

A minus inside a word is just a letter (`e-mail`), and `--` is text. A `name:` that isn't a
filter is reported as a likely typo (`foldr:` → "Did you mean folder:?"); addresses
(`https://…`) and times (`10:30`) are plain text.

## Limits

At most 1,000 characters, 64 parts, and 8 levels of nesting; any single word, phrase or
name at most 200 characters. One `sort:` per search, outside brackets, and never negated.

## Grammar

```
search   := orExpr? EOF
orExpr   := andExpr ( "OR" andExpr )*
andExpr  := unary ( "AND"? unary )*
unary    := "-" unary | primary
primary  := "(" orExpr ")" | field | PHRASE | WORD
field    := NAME ":" ( VALUE | PHRASE )
NAME     := feed | folder | tag | is | author | title | after | before
          | lang | has | domain | sort          (any case)
PHRASE   := '"' ( any character except '"' or '\', or '\"' or '\\' )* '"'
WORD     := characters up to whitespace, "(", ")" or '"'
```

`parseSearch` (in `src/parse.ts`) implements this and reports problems with the range of
characters they concern; `printSearch` writes a search back in standard form, and parsing
that gives the same tree.
