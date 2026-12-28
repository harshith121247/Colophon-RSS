'use client';

import { Bookmark, Rows3 } from 'lucide-react';
import { useState } from 'react';
import { duration, plural } from './format';
import { Icon } from './parts';
import { arrange, type Book } from './shelf';

/** Spine heights, so the shelf looks like books rather than a chart. */
const HEIGHTS = [88, 100, 79, 93, 84, 97, 76, 90];
/** Sheets drawn in the pile, however many articles it holds. */
const MAX_SHEETS = 40;

interface Props {
  /** "everything", or the folder's or feed's name. */
  what: string;
  books: Book[];
  hasSaved: boolean;
  onOpen: (id: number) => void;
  onSaved: () => void;
  onShowRead: () => void;
}

/** The end of a list: you are done, and this is what you read. */
export function Done({ what, books: opened, hasSaved, onOpen, onSaved, onShowRead }: Props) {
  const [listed, setListed] = useState(false);
  const { books, pile } = arrange(opened);
  const total = opened.reduce((sum, b) => sum + b.minutes, 0);
  const sheets = pile.slice(0, MAX_SHEETS);
  return (
    <div className="done">
      {opened.length > 2 && (
        <ol className="shelf" aria-label="What you opened today">
          {books.map((book, i) => (
            <li
              key={book.id}
              style={{
                flexGrow: Math.max(book.minutes, 1),
                height: `${String(HEIGHTS[i % HEIGHTS.length])}%`,
              }}
            >
              <button
                data-tone={(i * 3 + 1) % 4}
                title={book.title}
                onClick={() => {
                  onOpen(book.id);
                }}
              >
                <span>{book.title}</span>
              </button>
            </li>
          ))}
          {pile.length > 0 && (
            <li className="pile">
              <button
                aria-label={`${plural(pile.length, 'shorter read')}: show the full list`}
                onClick={() => {
                  setListed(true);
                }}
              >
                {sheets.map((sheet, i) => (
                  <i
                    key={sheet.id}
                    style={{
                      height: `${String(Math.min(8, 250 / sheets.length))}px`,
                      width: `${String(82 + ((i * 7) % 5) * 4)}%`,
                      marginInlineStart: `${String((i * 5) % 3)}%`,
                    }}
                  />
                ))}
              </button>
            </li>
          )}
        </ol>
      )}
      <h2>That’s it, you’ve caught up with {what}.</h2>
      {opened.length > 0 && (
        <p className="muted">
          Today you opened {plural(opened.length, 'article')}
          {total > 0 && `, about ${duration(total)} of reading`}
          {pile.length > 0 &&
            `: your ${String(books.length)} longest, and ${String(pile.length)} shorter ones in the pile`}
          .
        </p>
      )}
      <p className="actions">
        {opened.length > 2 && (
          <button
            className="quiet"
            aria-expanded={listed}
            onClick={() => {
              setListed(!listed);
            }}
          >
            <Icon of={Rows3} /> {listed ? 'Hide the list' : `See all ${String(opened.length)}`}
          </button>
        )}
        {hasSaved && (
          <button className="quiet" onClick={onSaved}>
            <Icon of={Bookmark} /> Read a saved article
          </button>
        )}
        <button className="quiet" onClick={onShowRead}>
          Show articles you’ve read
        </button>
      </p>
      {listed && (
        <ol className="contents">
          {opened.map((book) => (
            <li key={book.id}>
              <button
                onClick={() => {
                  onOpen(book.id);
                }}
              >
                <span>{book.title}</span>
                <i aria-hidden="true" />
                <span className="num muted">{book.minutes} min</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
