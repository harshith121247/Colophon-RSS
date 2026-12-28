import { CATALOG, TOPIC_WORDS } from '@colophon/contracts';
import { describe, expect, it } from 'vitest';
import { findTopics } from './match';

const topics = CATALOG.map((t) => ({ ...t, words: TOPIC_WORDS[t.id] ?? '' }));
const ids = (text: string) => findTopics(topics, text).map((t) => t.id);

describe('finding topics by everyday words', () => {
  it.each([
    ['aeroplanes', 'aviation'],
    ['Airplane', 'aviation'],
    ['fighter jets', 'aviation'],
    ['aeroplane crash stories', 'aviation'],
    ['helicopter', 'aviation'],
    ['motorbikes', 'cars'],
    ['robot', 'robotics'],
    ['farmer', 'agriculture'],
    ['cooking recipes', 'food'],
    ['smartphones', 'technology'],
    ['books', 'culture'],
    ['trains', 'industry'],
    ['bollywood', 'film'],
    ['photographers', 'photography'],
    ['schools', 'education'],
    ['dogs', 'climate'],
    ['weddings', 'relationships'],
    ['houses', 'real-estate'],
    ['jobs', 'management'],
    ['the planes', 'aviation'],
  ])('%s finds %s', (text, topic) => {
    expect(ids(text)).toContain(topic);
  });

  it('forgives a typing mistake in a longer word', () => {
    expect(ids('aeroplnes')).toContain('aviation');
    expect(ids('crikcet')).toContain('sport');
    expect(ids('photografy')).toContain('photography');
  });

  it('doesn’t take one word for another', () => {
    expect(ids('ai')).toContain('ai');
    expect(ids('ai')).not.toContain('aviation');
    expect(ids('rain')).not.toContain('mind');
    expect(ids('horses')).not.toContain('real-estate');
    expect(ids('zzqxv')).toEqual([]);
    expect(ids('?!')).toEqual([]);
  });

  it('finds single websites, also in other alphabets', () => {
    const sites = (text: string) =>
      findTopics(topics, text).flatMap((t) => t.sites.map((s) => s.id));
    expect(sites('veritas')).toEqual(['yt-veritasium']);
    expect(sites('తెలుగు')).toEqual(['bbc-telugu']);
  });
});
