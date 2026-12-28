# Third-party feed fixtures

Test inputs borrowed from two open-source feed parsers, used under their licenses (kept
beside the files). Only the feed documents are copied; Colophon's expected output for
each one lives in `fixtures/feeds/__golden__/` and is produced by our own normalizer.

| Folder | Source | License |
| --- | --- | --- |
| `gofeed/` | [mmcdole/gofeed](https://github.com/mmcdole/gofeed) `testdata/samples` | MIT (`gofeed/LICENSE`) |
| `feedparser/` | [kurtmckee/feedparser](https://github.com/kurtmckee/feedparser) `tests/` | BSD 2-Clause (`feedparser/LICENSE`) |

feedparser cases may declare an HTTP header in their leading comment
(`Header: Content-type: …`); the corpus test passes it to the parser.
