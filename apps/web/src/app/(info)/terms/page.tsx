import type { Metadata } from 'next';
import Link from 'next/link';
import { contactEmail } from '../../../lib/contact';

export const metadata: Metadata = { title: 'Terms' };

export default async function TermsPage() {
  const email = await contactEmail();
  return (
    <>
      <h1>Terms</h1>
      <p className="muted">Last changed on 24 December 2026.</p>
      <p>By making an account you agree to these. They are short on purpose.</p>

      <h2>What Colophon is</h2>
      <p>
        A free reader for the websites you choose to follow. It is run by a very small team, without
        a promise that it is always there or never loses anything. You can download your data from
        Settings whenever you like.
      </p>

      <h2>Your account</h2>
      <p>
        Use an email address of your own and keep your password to yourself. One person, one
        account. Tell us if you think somebody else is using it.
      </p>

      <h2>Please don’t</h2>
      <ul>
        <li>break the law with it, or use it to harm or harass anybody;</li>
        <li>try to get into other people’s accounts or into the server;</li>
        <li>overload it, or use it to copy websites in bulk;</li>
        <li>open accounts by machine.</li>
      </ul>
      <p>We may limit or block an account that does. We will say why if you ask.</p>

      <h2>The articles</h2>
      <p>
        They belong to the people who wrote them. Colophon shows what a website offers in its feed,
        for your own reading, and links to the original. It doesn’t give you the right to publish
        them again.
      </p>

      <h2 id="report">Report something</h2>
      <p>
        Is something of yours shown here that shouldn’t be, or is somebody misusing Colophon? Write
        to <a href={`mailto:${email}`}>{email}</a> with the address of the feed or article. If you
        run a website and don’t want it to be read here, tell us and we stop fetching it.
      </p>

      <h2>If something goes wrong</h2>
      <p>
        Colophon is offered as it is. As far as the law allows, we are not liable for damage that
        comes from using it or from not being able to. Rights the law gives you as a consumer stay
        yours.
      </p>

      <h2>Changes and leaving</h2>
      <p>
        We may change these terms or stop Colophon, and will tell you in good time so that you can
        take your data with you. You can leave at any time: Settings, then “Delete my account”. How
        we treat your data is on the <Link href="/privacy">privacy page</Link>.
      </p>
    </>
  );
}
