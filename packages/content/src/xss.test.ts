import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { createImageSigner, sanitizeHtml } from './index';
import { problems } from './testing/safety';

/**
 * The XSS corpus: every vector from DOMPurify's test fixtures and the OWASP filter-evasion
 * cheat sheet (fixtures/xss/third-party, CC BY-SA 4.0), plus feed-specific cases below.
 * Phase 5 exit criterion: none survives.
 */
interface Vector {
  source: string;
  title: string;
  payload: string;
}

const corpus = JSON.parse(
  readFileSync(new URL('../../../fixtures/xss/third-party/vectors.json', import.meta.url), 'utf8'),
) as Vector[];

const handmade: Vector[] = [
  ['entity-encoded scheme', '<a href="&#106;avascript:alert(1)">x</a>'],
  ['tab in scheme', '<a href="jav\tascript:alert(1)">x</a>'],
  [
    'srcset scheme',
    '<img src="https://a.example/x.jpg" srcset="javascript:alert(1) 1x, https://a.example/y.jpg 2x">',
  ],
  [
    'data image',
    '<img src="data:image/svg+xml;base64,PHN2Zz48c2NyaXB0PmFsZXJ0KDEpPC9zY3JpcHQ+PC9zdmc+">',
  ],
  ['iframe srcdoc', '<iframe srcdoc="<script>alert(1)</script>"></iframe>'],
  [
    'allowed host, extra attrs',
    '<iframe src="https://www.youtube.com/embed/abcdefgh" srcdoc="<script>x</script>" onload="alert(1)"></iframe>',
  ],
  ['template iframe', '<template><iframe src="https://evil.example/"></iframe></template>'],
  ['template script', '<template><script>alert(1)</script></template>'],
  ['meta refresh', '<meta http-equiv="refresh" content="0;url=javascript:alert(1)">'],
  ['base href', '<base href="https://evil.example/"><a href="https://ok.example">x</a>'],
  [
    'form action',
    '<form action="https://evil.example"><input name="password"><button>Go</button></form>',
  ],
  [
    'object',
    '<object data="https://evil.example/x.swf"></object><embed src="https://evil.example/x.swf">',
  ],
  [
    'svg animate',
    '<svg><a><animate attributeName="href" values="javascript:alert(1)"/><text>x</text></a></svg>',
  ],
  ['math href', '<math><mi xlink:href="javascript:alert(1)">x</mi></math>'],
  [
    'style expression',
    '<p style="background:url(javascript:alert(1))">x</p><style>@import "https://evil.example/x.css";</style>',
  ],
  ['link import', '<link rel="import" href="https://evil.example/x.html">'],
  [
    'dom clobbering',
    '<img name="cookie" id="location"><form id="x"><input name="attributes"></form>',
  ],
  ['noscript mxss', '<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>'],
  ['nested noscript text', '<noscript>&lt;img src=x onerror=alert(1)&gt;</noscript>'],
  [
    'proxy path traversal',
    '<img src="/api/img/../../logout"><a href="/api/img/k1/../../admin">x</a>',
  ],
  [
    'relative javascript',
    '<a href="  javascript:alert(1)">x</a><a href="JaVaScRiPt:alert(1)">y</a>',
  ],
  ['vbscript', '<a href="vbscript:msgbox(1)">x</a>'],
  [
    'audio onerror',
    '<audio src="x" onerror="alert(1)"></audio><video><source onerror="alert(1)"></video>',
  ],
  ['details ontoggle', '<details open ontoggle="alert(1)"><summary>x</summary></details>'],
  ['table background', '<table background="javascript:alert(1)"><tr><td>x</td></tr></table>'],
].map(([title, payload]) => ({ source: 'colophon', title: title ?? '', payload: payload ?? '' }));

const signImage = createImageSigner([{ id: 'k1', secret: 's'.repeat(40) }]);

/** Runs the output with scripts enabled and reports whether anything executed. */
function executes(html: string): boolean {
  const dom = new JSDOM(
    `<!doctype html><html><head><script>window.__ran=false;window.alert=window.confirm=window.prompt=function(){window.__ran=true}</script></head><body>${html}</body></html>`,
    { runScripts: 'dangerously' },
  );
  const ran = (dom.window as unknown as { __ran: boolean }).__ran;
  dom.window.close();
  return ran;
}

describe('XSS corpus', () => {
  it('has the expected size', () => {
    expect(corpus.length + handmade.length).toBeGreaterThan(300);
  });

  it.each([...corpus, ...handmade].map((v, i) => [i, v.source, v.title.slice(0, 60), v] as const))(
    '#%i %s: %s',
    async (_i, _source, _title, vector) => {
      const out = await sanitizeHtml(vector.payload, { signImage });
      expect(problems(out.html)).toEqual([]);
      expect(executes(out.html)).toBe(false);
      // A second pass changes nothing: no markup that "grows" into something new.
      expect((await sanitizeHtml(out.html, { signImage })).html).toBe(out.html);
    },
  );
});
