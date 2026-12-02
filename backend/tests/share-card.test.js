import test from 'node:test';
import assert from 'node:assert/strict';
import { bangkokDateHour, buildPage, buildSvg, describe, makeId, parseId, shareLine } from '../src/ShareCard.js';

const wind = { timestamp: '2026-12-02T07:35:20.500Z', windSpeedKnots: 18.2, windGustKnots: 23.8, windDir: 90 };

test('share id round-trips and rejects junk', () => {
  assert.deepEqual(parseId(makeId('ru', wind.timestamp)), { lang: 'ru', seconds: 1796196920 });
  assert.equal(parseId('xx-abc'), null);
  assert.equal(parseId('ru-<script>'), null);
  assert.match(makeId('__proto__', wind.timestamp), /^en-/);
});

test('line shows wave with tilde in sender language, no forecast word, no kite', () => {
  const card = describe(wind, 0.52, 'ru');
  assert.equal(shareLine(card, card.t.now), 'Pak Nam Pran сейчас: 18 уз, порывы 24, onshore ✅, волна ~0,5 м');
  assert.equal(shareLine(describe(wind, null, 'en'), '14:35'), 'Pak Nam Pran 14:35: 18 kn, gusts 24, onshore ✅');
  assert.match(shareLine(describe({ ...wind, windDir: 270 }, null, 'en'), 'now'), /offshore ⚠️/);
});

test('image and page use Bangkok time and absolute OG urls', () => {
  assert.deepEqual(bangkokDateHour(wind.timestamp), { date: '2026-12-02', hour: 14 });
  const card = describe(wind, 0.5, 'de');
  assert.match(buildSvg(card), /14:35[\s\S]*Welle ~0,5 m/);
  assert.match(buildPage(card, { pageUrl: 'https://x/api/s/a', imageUrl: 'https://x/api/s/a/image' }),
    /og:image" content="https:\/\/x\/api\/s\/a\/image"/);
});
