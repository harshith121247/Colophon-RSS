import Link from 'next/link';
import type { ReactNode } from 'react';
import { Wordmark } from '../components/wordmark';
import { contactEmail } from '../lib/contact';

/** Pictures of the app itself, with made-up articles (`public/front/README.md`). */
function Shot(props: {
  name: string;
  alt: string;
  width: number;
  height: number;
  first?: boolean;
}) {
  return (
    <img
      className="shot"
      src={`/front/${props.name}.webp`}
      alt={props.alt}
      width={props.width}
      height={props.height}
      loading={props.first ? 'eager' : 'lazy'}
    />
  );
}

function Part({ title, text, children }: { title: string; text: string; children: ReactNode }) {
  return (
    <section className="front-part">
      <div>
        <h2>{title}</h2>
        <p className="lead">{text}</p>
      </div>
      {children}
    </section>
  );
}

/** What a visitor sees before they have an account. */
export async function FrontPage() {
  return (
    <div className="front">
      <header>
        <div className="front-wide">
          <Wordmark />
          <Link href="/login">Sign in</Link>
          <Link href="/login" className="primary">
            Start reading
          </Link>
        </div>
      </header>
      <main className="front-wide">
        <section className="front-hero">
          <h1>
            Read what you love. <br />
            Then be done.
          </h1>
          <p className="lead">
            New articles from the websites you like, together on one calm page. When you’ve read
            them, Colophon tells you so.
          </p>
          <Link href="/login" className="primary">
            Start reading, it’s free
          </Link>
          <p className="front-note">No ads. No card needed.</p>
          <div className="front-stage">
            <Shot
              name="list"
              alt="Colophon on a computer: folders of websites on the left, today’s articles on the right"
              width={1200}
              height={760}
              first
            />
            <Shot name="phone" alt="The same articles on a phone" width={390} height={800} first />
          </div>
        </section>
        <Part
          title="Pick a topic, not a web address"
          text="Choose science, food, design or dozens of others, and follow good websites with one click. Have a favourite blog? Paste its link."
        >
          <Shot
            name="topics"
            alt="Topics to choose from, such as technology, science, design and food"
            width={1360}
            height={665}
          />
        </Part>
        <Part
          title="It has an end"
          text="Most feeds never stop. Here you reach the last article, and find what you read today on a small shelf."
        >
          <Shot
            name="shelf"
            alt="The end of the list: “That’s it, you’ve caught up with everything”, over a shelf with a book for each article"
            width={940}
            height={680}
          />
        </Part>
        <Part
          title="Just the article"
          text="Clean text at the size you like, without banners and pop-ups. Light or dark, on your computer or your phone."
        >
          <Shot
            name="article"
            alt="An open article: a headline, the text and its photo, and nothing else"
            width={940}
            height={650}
          />
        </Part>
        <ul className="front-three">
          <li>
            <h3>Saved articles come back</h3>
            <p>
              What you save for later returns after a few days, so it gets read and not forgotten.
            </p>
          </li>
          <li>
            <h3>Nothing is lost by accident</h3>
            <p>Marked everything as read? One key brings it back, for a whole day.</p>
          </li>
          <li>
            <h3>Find it again</h3>
            <p>Search every article from the websites you follow, by word, topic or date.</p>
          </li>
        </ul>
        <section className="front-private">
          <h2>What you read is your business</h2>
          <p className="lead">Colophon doesn’t sell your data or show you ads.</p>
          <ul>
            <li>Hidden trackers are taken out of articles before you see them</li>
            <li>Download everything you have here, whenever you want</li>
            <li>Delete your account yourself, at once</li>
          </ul>
        </section>
        <section className="front-end">
          <h2>Ten minutes from now, you could be caught up.</h2>
          <Link href="/login" className="primary">
            Start reading, it’s free
          </Link>
        </section>
      </main>
      <footer>
        <div className="front-wide">
          <span>Colophon</span>
          <Link href="/privacy">Privacy</Link>
          <Link href="/terms">Terms</Link>
          <a href={`mailto:${await contactEmail()}`}>Contact</a>
        </div>
      </footer>
    </div>
  );
}
