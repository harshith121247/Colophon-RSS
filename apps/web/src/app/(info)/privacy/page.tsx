import type { Metadata } from 'next';
import { contactEmail } from '../../../lib/contact';

export const metadata: Metadata = { title: 'Privacy' };

export default async function PrivacyPage() {
  const email = await contactEmail();
  return (
    <>
      <h1>Privacy</h1>
      <p className="muted">Last changed on 28 December 2026.</p>
      <p>
        Colophon is a place to read, not to be watched. We keep what it needs to work, show no
        advertising, and sell nothing.
      </p>

      <h2>What we keep</h2>
      <ul>
        <li>
          <strong>Your account:</strong> your email address, your password if you choose one (in a
          form nobody can read back), your time zone, your settings, and your name if you give one.
        </li>
        <li>
          <strong>Your library:</strong> the feeds you follow, your folders, tags and searches, the
          articles you star or save, and which ones you have read.
        </li>
        <li>
          <strong>What you did, for a while:</strong> such as opening or starring an article. Undo
          and the “Tidy up” page need it. It is deleted after about 13 months.
        </li>
        <li>
          <strong>Signing in:</strong> when, with which browser, and a scrambled form of your
          internet address, so that we can notice misuse.
        </li>
        <li>
          <strong>If you use Google to sign in:</strong> Google tells us your email address, your
          name and the number of your Google account, and nothing else. We don’t tell Google what
          you follow or read. It does learn that you signed in to Colophon.
        </li>
      </ul>

      <h2>What others see</h2>
      <p>
        Other readers never see what you follow or read. The people who run Colophon can see your
        email address, when you last used it and how many feeds you follow, but not which ones on
        any of our screens.
      </p>
      <p>
        Our server fetches the feeds and pictures for you, so websites don’t learn who is reading.
        We also remove their hidden trackers. Two things do reach a website: a video you see in an
        article comes from its player, such as YouTube, and opening the original page is an ordinary
        visit.
      </p>

      <h2>Who helps us</h2>
      <p>
        The server, its backups and our emails are run on services of other companies, who handle
        this data only to provide that. Backups are encrypted before they leave the server.
      </p>

      <h2>Cookies</h2>
      <p>
        Two: one keeps you signed in, one remembers how you like pages to look. A third exists for
        up to ten minutes while you sign in with Google. None of them follows you anywhere. Recent
        articles are also kept on your device, so that you can read without a connection. Signing
        out removes them.
      </p>

      <h2>Your choices</h2>
      <ul>
        <li>
          <strong>Take it with you:</strong> Settings, then “Download my data”.
        </li>
        <li>
          <strong>Correct it:</strong> your name, time zone and settings are yours to change.
        </li>
        <li>
          <strong>Delete it:</strong> Settings, then “Delete my account”. It is gone at once, and
          from our backups within five weeks.
        </li>
      </ul>
      <p>
        An address that is never confirmed is deleted after a week. Colophon is not meant for
        children under 13. Where the law asks for a parent’s permission at an older age, please get
        it first.
      </p>

      <h2>Questions and complaints</h2>
      <p>
        Write to <a href={`mailto:${email}`}>{email}</a>. If we change this page in a way that
        matters, we will tell you before it applies.
      </p>
    </>
  );
}
