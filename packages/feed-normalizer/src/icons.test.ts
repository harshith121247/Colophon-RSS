import { describe, expect, it } from 'vitest';
import { discoverIcons } from './icons';

describe('discoverIcons', () => {
  it('puts an icon that is just big enough first, and the usual place last', () => {
    const page = `<head>
      <link rel="shortcut icon" href="/favicon.png">
      <link rel="icon" sizes="32x32" href="/32.png">
      <link rel="icon" sizes="512x512" href="/512.png">
      <link rel="apple-touch-icon" href="/touch.png?a=1&amp;b=2">
      <link rel="icon" sizes="96x96" href="/96.png"></head>`;
    expect(discoverIcons(page, 'https://site.example/blog/')).toEqual([
      'https://site.example/96.png',
      'https://site.example/touch.png?a=1&b=2',
      'https://site.example/512.png',
      'https://site.example/32.png',
      'https://site.example/favicon.png',
      'https://site.example/apple-touch-icon.png',
    ]);
  });

  it('leaves out SVG, ICO, unsafe addresses and repeats, and honours <base>', () => {
    const page = `<base href="https://cdn.example/x/"><link rel="icon" href="a.svg">
      <link rel="icon" type="image/svg+xml" href="b"><link rel="icon" href="favicon.ico">
      <link rel="icon" href="javascript:alert(1)"><link rel="icon" href="data:image/png;base64,AA">
      <link rel="mask-icon" href="m.png"><link rel="icon" href="i.png"><link rel="icon" href="i.png">`;
    expect(discoverIcons(page, 'https://site.example/')).toEqual([
      'https://cdn.example/x/i.png',
      'https://site.example/apple-touch-icon.png',
    ]);
  });
});
