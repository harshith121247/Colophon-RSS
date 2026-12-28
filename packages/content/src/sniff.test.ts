import { FIXTURE_JPEG, FIXTURE_PNG } from '@colophon/testing';
import { describe, expect, it } from 'vitest';
import { sniffImageType } from './sniff';

const pad = (head: number[] | string, n = 16) => {
  const b = Buffer.alloc(n);
  (typeof head === 'string' ? Buffer.from(head, 'latin1') : Buffer.from(head)).copy(b);
  return b;
};

describe('sniffImageType', () => {
  it('recognizes the allowed raster formats by their bytes', () => {
    expect(sniffImageType(FIXTURE_JPEG)).toBe('image/jpeg');
    expect(sniffImageType(FIXTURE_PNG)).toBe('image/png');
    expect(sniffImageType(pad('GIF89a'))).toBe('image/gif');
    expect(sniffImageType(pad('RIFF\x00\x00\x00\x00WEBPVP8 '))).toBe('image/webp');
    expect(sniffImageType(pad('\x00\x00\x00\x1cftypavif\x00\x00\x00\x00', 32))).toBe('image/avif');
    expect(sniffImageType(pad('\x00\x00\x00\x20ftypmif1\x00\x00\x00\x00mif1avif', 40))).toBe(
      'image/avif',
    );
  });

  it('refuses SVG, HTML, video, and short bodies', () => {
    expect(sniffImageType(pad('<svg xmlns="http://www.w3.org/2000/svg">', 48))).toBeNull();
    expect(sniffImageType(pad('<!doctype html><html>', 32))).toBeNull();
    expect(sniffImageType(pad('\x00\x00\x00\x20ftypisom\x00\x00\x00\x00mp41', 40))).toBeNull();
    expect(sniffImageType(Buffer.from([0xff, 0xd8]))).toBeNull();
  });
});
