import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { ApiRouter } from '../src/ApiRouter.js';
import { bangkokDateHour, buildPage, buildSvg, describe, makeId, parseId, shareLine } from '../src/ShareCard.js';
import { buildChart, collectSummary, windColor } from '../src/WindSummary.js';

const HOUR = 3600e3;
const at = iso => Date.parse(iso);
const NOW = '2026-12-02T07:00:00.000Z'; // 14:00 Bangkok
const summary = (over = {}) => ({
  timestamp: NOW, speed: 18.2, gust: 23.8, windDir: 90, trendChange: 3.1, direction: 'stable', wave: 0.52,
  measured: [{ at: at(NOW) - 2 * HOUR, knots: 10 }, { at: at(NOW) - 5 * 60e3, knots: 17 }],
  forecast: [19, 20, 18, 16].map((knots, i) => ({ at: at(NOW) + (i + 1) * HOUR, knots })),
  ...over
});
const clean = svg => assert.doesNotMatch(svg, /NaN|undefined|Infinity|null/);

test('share id round-trips and rejects junk', () => {
  const legacyId = `ru-${(at(NOW) + 123).toString(36)}-7i`;
  const parsed = { lang: 'ru', timestamp: at(NOW) + 123, direction: 270, unit: 'knots' };
  assert.equal(makeId('ru', at(NOW) + 123, 270), legacyId);
  assert.deepEqual(parseId(legacyId), parsed);
  assert.deepEqual(parseId(makeId('ru', at(NOW) + 123, 270, 'ms')), { ...parsed, unit: 'ms' });
  assert.equal(parseId(`${legacyId}-mph`), null);
  assert.equal(parseId('xx-abc'), null);
  assert.equal(parseId('ru-<script>'), null);
  assert.match(makeId('__proto__', NOW, 90), /^en-/);
});

test('a shared reading keeps its original conditions after the summary cache is cleared', async t => {
  const timestamp = Date.now() - 1000;
  let windDir = 90;
  const stored = new Map();
  const router = Object.create(ApiRouter.prototype);
  router.router = express.Router();
  router.shareImages = new Map();
  router.dbManager = {
    getLatestData: async () => ({ timestamp: new Date(timestamp) }),
    getShareSummary: async (date, direction) => stored.get(`${date.getTime()}-${direction}`),
    saveShareSummary: async (date, direction, data) => {
      stored.set(`${date.getTime()}-${direction}`, data);
      return data;
    }
  };
  router.formatWindData = () => ({ windDir });
  router.getSummary = async () => summary({ timestamp: new Date(timestamp), speed: 18.2, windDir });
  router.setupShareRoutes();
  const app = express();
  app.use('/api', router.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const previous = await fetch(`${base}/api/wind/summary?at=${timestamp - 1}`);
  assert.equal(previous.status, 409);
  assert.equal(stored.size, 0);

  const prepare = (direction, unit = 'knots') => fetch(`${base}/api/share?lang=ru&at=${timestamp}&dir=${direction}&unit=${unit}`, { method: 'POST' });
  const response = await prepare(90);
  assert.equal(response.status, 200);
  const payload = await response.json();
  const path = new URL(payload.url).pathname;
  assert.equal(path.split('/').at(-1), makeId('ru', timestamp, 90));
  assert.match(payload.text, /18 уз/);
  const metric = await (await prepare(90, 'ms')).json();
  const metricPath = new URL(metric.url).pathname;
  assert.equal(metricPath, `${path}-ms`);
  assert.match(metric.text, /9 м\/с, порывы 12/);
  assert.equal(stored.size, 1);
  windDir = 270;
  assert.equal((await prepare(90)).status, 409);
  const corrected = await prepare(270);
  assert.equal(corrected.status, 200);
  const next = await corrected.json();
  assert.notEqual(next.url, payload.url);
  assert.match(next.text, /offshore ⚠️/);
  router.getSummary = async () => { throw new Error('The sources must not be queried again'); };
  const landing = await fetch(base + path);
  assert.equal(landing.status, 200);
  assert.match(await landing.text(), /property="og:title" content="18 уз"/);
  const metricPage = await (await fetch(base + metricPath)).text();
  assert.match(metricPage, /property="og:title" content="9 м\/с"/);
  assert.doesNotMatch(metricPage, /порывы|волна|onshore/);
  assert.ok(metricPage.includes(`${metricPath}/image`));
  const offshorePage = await (await fetch(base + new URL(next.url).pathname)).text();
  assert.match(offshorePage, /property="og:description" content="[^"]+ · Ветер от берега"/);
});

test('an ongoing batch of previews leaves room for the live outlook', { timeout: 3000 }, async t => {
  const timestamp = Date.now() - 1000;
  const pendingPreview = Promise.withResolvers();
  const allAdmitted = Promise.withResolvers();
  let accountedFor = 0;
  const account = () => { if (++accountedFor === 12) allAdmitted.resolve(); };
  const router = Object.create(ApiRouter.prototype);
  router.router = express.Router();
  router.shareImages = new Map();
  router.dbManager = {
    getLatestData: async () => ({ timestamp: new Date(timestamp) }),
    getShareSummary: () => {
      account();
      return pendingPreview.promise;
    }
  };
  router.getSummary = async () => summary({ timestamp: new Date(timestamp).toISOString() });
  router.setupShareRoutes();
  const app = express();
  app.use('/api', router.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;

  const previews = Array.from({ length: 12 }, async (_, index) => {
    const response = await fetch(`${base}/api/s/${makeId('en', timestamp - index, 90)}/image`);
    if (response.status === 503) account();
    return response.status;
  });

  try {
    await allAdmitted.promise;
    const response = await fetch(base + '/api/wind/summary');
    assert.equal(response.status, 200);
    assert.match((await response.json()).chart, /<svg/);
  } finally {
    pendingPreview.resolve(null);
    await Promise.all(previews);
  }
});

test('concurrent visitors share the lookup and save for the same reading', { timeout: 3000 }, async t => {
  const timestamp = Date.now() - 1000;
  const reading = Promise.withResolvers();
  let lookups = 0;
  let saves = 0;
  const router = Object.create(ApiRouter.prototype);
  router.router = express.Router();
  router.dbManager = {
    getLatestData: () => { lookups++; return reading.promise; },
    getShareSummary: async () => null,
    saveShareSummary: async (date, direction, data) => { saves++; return data; }
  };
  router.formatWindData = () => ({ windDir: 90 });
  router.getSummary = async () => summary({ timestamp: new Date(timestamp).toISOString() });
  router.setupShareRoutes();
  const app = express();
  const arrived = Promise.withResolvers();
  let requests = 0;
  app.use('/api', (req, res, next) => {
    if (++requests === 12) arrived.resolve();
    next();
  }, router.router);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const clients = Array.from({ length: 6 }, () => [
    fetch(`${base}/wind/summary?at=${timestamp}`),
    fetch(`${base}/share?at=${timestamp}&dir=90`, { method: 'POST' })
  ]).flat();
  await arrived.promise;
  reading.resolve({ timestamp: new Date(timestamp) });
  const responses = await Promise.all(clients);
  assert.ok(responses.every(response => response.status === 200));
  assert.equal(lookups, 1);
  assert.equal(saves, 1);
});

test('a stalled latest-reading lookup admits at most 128 waiting requests', async () => {
  const handlers = new Map();
  const reading = Promise.withResolvers();
  const router = Object.create(ApiRouter.prototype);
  router.router = { get: (path, handler) => handlers.set(path, handler), post() {} };
  router.dbManager = {
    getLatestData: (station, timeout) => {
      assert.equal(station, 'pak_nam_pran');
      assert.equal(timeout, 5000);
      return reading.promise;
    }
  };
  router.setupShareRoutes();
  const request = { method: 'GET', query: {} };
  const response = () => ({
    setHeader() { return this; },
    status(code) { this.code = code; return this; },
    end() {},
    json() {}
  });
  const handler = handlers.get('/wind/summary');
  const waiters = Array.from({ length: 128 }, () => handler(request, response()));
  const overflow = response();
  const rejected = handler(request, overflow);
  reading.resolve(null);
  await Promise.all([...waiters, rejected]);
  assert.equal(overflow.code, 503);
});

test('line shows wave with tilde in sender language, no forecast word, no kite', () => {
  const card = describe(summary(), 'ru');
  assert.equal(shareLine(card, card.t.now), 'Pak Nam Pran сейчас: 18 уз, порывы 24, onshore ✅, волна ~0,5 м');
  assert.equal(shareLine(describe(summary({ wave: null }), 'en'), '14:00'), 'Pak Nam Pran 14:00: 18 kn, gusts 24, onshore ✅');
  assert.match(shareLine(describe(summary({ windDir: 270 }), 'en'), 'now'), /offshore ⚠️/);
});

test('card shows trend, steadiness, forecast values; offshore is spelled out', () => {
  const svg = buildSvg(describe(summary(), 'ru'));
  for (const part of ['2 декабря · 14:00', 'Порывы до 24 уз', '+3 уз за 30 мин', 'Направление держится · волна ~0,5 м', '>20<', '18:00']) {
    assert.ok(svg.includes(part), part);
  }
  assert.doesNotMatch(svg, /Ветер от берега|JollyKite/);
  assert.match(buildSvg(describe(summary({ windDir: 270 }), 'ru')), /Ветер от берега/);
  clean(svg);
});

test('metric cards convert speed, gusts, trend, scale labels and forecast while keeping knots-based colors', () => {
  const card = describe(summary({ speed: 32, trendChange: 2.6, forecast: [{ at: at(NOW) + HOUR, knots: 23 }] }), 'ru', 'ms');
  const svg = buildSvg(card);
  assert.match(svg, />16<tspan[^>]*>м\/с<\/tspan>/);
  assert.match(svg, /Порывы до 12 м\/с/);
  assert.match(svg, /\+1 м\/с за 30 мин/);
  assert.match(svg, /font-size="18"[^>]*>15<\/text>/);
  assert.match(svg, /font-size="32"[^>]*>12<\/text>/);
  assert.match(svg, /Опасно сильный ветер/);
  assert.match(svg, /width="320"[^>]*fill="#8B0000"/);
  assert.match(svg, /волна ~0,5 м/);
});

test('the share chart starts at zero and scales measured and forecast wind in the selected units', () => {
  const steady = summary({
    speed: 19,
    measured: [{ at: at(NOW) - HOUR, knots: 18 }],
    forecast: [{ at: at(NOW) + HOUR, knots: 20 }]
  });
  const labels = svg => Array.from(svg.matchAll(/font-size="20" text-anchor="end" fill-opacity="0.82"[^>]*>([^<]+)<\/text>/g), m => m[1]);
  assert.deepEqual(labels(buildSvg(describe(steady, 'ru'))), ['уз', '0', '10', '20', '30']);
  assert.deepEqual(labels(buildSvg(describe(steady, 'ru', 'ms'))), ['м/с', '0', '5', '10', '15']);

  const calm = summary({ speed: 0, measured: [], forecast: [] });
  const calmSvg = buildSvg(describe(calm, 'en', 'ms'));
  assert.deepEqual(labels(calmSvg), ['m/s', '0', '1', '2', '3']);
  assert.match(calmSvg, /cy="555" r="11"/);

  const observedPeak = { ...calm, measured: [{ at: at(NOW) - HOUR, knots: 32 }] };
  assert.deepEqual(labels(buildSvg(describe(observedPeak, 'en'))), ['kn', '0', '20', '40']);
  assert.deepEqual(labels(buildChart(steady, { x: 50, y: 26, w: 488, h: 172, id: 'l', factor: describe(steady, 'ru', 'ms').factor })), ['0', '5', '10', '15']);
});

test('the share image and link preview spell out extreme speed and offshore direction when each applies', () => {
  for (const windDir of [90, 270]) {
    const card = describe(summary({ speed: 32, windDir }), 'en');
    const svg = buildSvg(card);
    assert.match(svg, /Dangerously strong wind/);
    assert.match(shareLine(card, '14:00'), /Dangerously strong wind/);
    const page = buildPage(card, { pageUrl: 'https://x/a', imageUrl: 'https://x/b' });
    const warning = windDir === 270 ? 'Offshore wind · Dangerously strong wind' : 'Dangerously strong wind';
    assert.ok(page.includes(`property="og:description" content="2 December · 14:00 · ${warning}"`));
    if (windDir === 270) assert.match(svg, /Offshore wind/);
  }
});

test('the link preview reports a hazardous gust in the selected unit', () => {
  const reading = summary({ gust: 35 });
  const urls = { pageUrl: 'https://x/a', imageUrl: 'https://x/b' };
  assert.match(buildPage(describe(reading, 'ru', 'knots'), urls),
    /property="og:description" content="2 декабря · 14:00 · Порывы до 35 уз"/);
  assert.match(buildPage(describe(reading, 'ru', 'ms'), urls),
    /property="og:description" content="2 декабря · 14:00 · Порывы до 18 м\/с"/);
});

test('Thai card avoids sara am: the server renderer misplaces it', () => {
  for (const direction of ['stable', 'variable', 'changing']) {
    assert.doesNotMatch(buildSvg(describe(summary({ direction, windDir: 270 }), 'th')), /\u0e33/);
  }
});

test('chart survives early morning, evening, gaps and the ends of the scale', () => {
  const box = { x: 0, y: 0, w: 550, h: 200, id: 'l' };
  const morning = buildChart(summary({ measured: [], trendChange: null, direction: null }), box);
  const evening = buildChart(summary({ forecast: [] }), box);
  const gap = buildChart(summary({
    measured: [{ at: at(NOW) - 2 * HOUR, knots: 10 }, { at: at(NOW) - 1.9 * HOUR, knots: 11 }, { at: at(NOW) - 5 * 60e3, knots: 17 }]
  }), box);
  const extreme = buildChart(summary({ speed: 33, forecast: [{ at: at(NOW) + HOUR, knots: 3 }] }), box);
  [morning, evening, gap, extreme].forEach(clean);
  assert.doesNotMatch(evening, /stroke-dasharray="12 12"/);
  assert.equal(gap.match(/r="3.5"/g).length, 1);
  assert.match(extreme, /stop-color="#FF2D55"/);
  assert.equal(windColor(18), '#FFD700');
  clean(buildSvg(describe(summary({ speed: 33, gust: null, wave: null, trendChange: -0.2 }), 'th')));
});

test('the chart anchors its 15-minute windows and forecast to the latest reading', () => {
  const latest = at(NOW) + 7 * 60e3;
  const reading = (minutesBefore, knots) => ({ at: latest - minutesBefore * 60e3, knots });
  const chart = buildChart(summary({
    timestamp: new Date(latest).toISOString(),
    speed: 18,
    measured: [reading(30, 2), reading(20, 18), reading(15, 6), reading(5, 14), reading(0, 18)],
    forecast: [{ at: latest + HOUR, knots: 20 }]
  }), { x: 0, y: 0, w: 180, h: 150, id: 'plot' });

  assert.match(chart, /<polyline points="95,100 110,100 120,60"[^>]+stroke-width="7"/);
  assert.match(chart, /<polyline points="120,60 180,50"[^>]+stroke-dasharray="12 12"/);
  assert.match(chart, /<circle cx="120" cy="60" r="11"/);
});

test('the join uses the gap between raw readings, even when the averaged point is farther away', () => {
  const chartAt = gap => buildChart(summary({
    measured: [
      { at: at(NOW) - 29 * 60e3, knots: 12 },
      { at: at(NOW) - gap * 60e3, knots: 14 }
    ]
  }), { x: 0, y: 0, w: 180, h: 150, id: 'plot' });

  assert.match(chartAt(20), /stroke-width="7"/);
  assert.doesNotMatch(chartAt(21), /stroke-width="7"/);
});

test('extra readings within one five-minute slot do not outweigh the other slots', () => {
  const reading = (minutesBefore, knots) => ({ at: at(NOW) - minutesBefore * 60e3, knots });
  const regular = [reading(12.5, 6), reading(7.5, 6), reading(2.5, 24)];
  const frequent = [...regular.slice(0, 2), ...[4.5, 4, 3.5, 3, 2.5, 2, 1.5, 1, 0.5].map(minute => reading(minute, 24))];
  const path = measured => buildChart(summary({ measured }), { x: 0, y: 0, w: 360, h: 150, id: 'plot' })
    .match(/<polyline points="([^"]+)"[^>]+stroke-width="7"/)[1];

  assert.equal(path(frequent), path(regular));
});

test('the zero-based chart fades to the baseline without filling station gaps', () => {
  const chart = buildChart(summary({
    measured: [
      { at: at(NOW) - 2 * HOUR, knots: 10 },
      { at: at(NOW) - 1.75 * HOUR, knots: 11 },
      { at: at(NOW) - 0.4 * HOUR, knots: 17 },
      { at: at(NOW) - 0.2 * HOUR, knots: 19 }
    ],
    forecast: [{ at: at(NOW) + HOUR, knots: 20 }]
  }), { x: 50, y: 40, w: 300, h: 160, id: 'plot' });
  assert.match(chart, /stop-opacity="0"/);
  const areas = Array.from(chart.matchAll(/<polygon points="([^"]+)"[^>]*>/g), match => match[1].split(' '));
  assert.equal(areas.length, 3);
  assert.deepEqual(areas.map(points => [points[0], points.at(-1)]), [
    ['50,200', '75,200'],
    ['210,200', '250,200'],
    ['250,200', '350,200']
  ]);
  assert.equal(chart.match(/stroke-width="7"/g).length, 2);
  assert.match(chart, /stroke-dasharray="12 12"/);
});

test('summary takes data as of the measurement and the next four forecast hours', async () => {
  const asked = [];
  const result = await collectSummary({
    dbManager: {
      getDataInRange: async () => [{ timestamp: new Date(at(NOW) - 3 * HOUR), wind_speed_knots: 8 }, { timestamp: new Date(NOW), wind_speed_knots: 18 }],
      calculateTrend: async (station, asOf) => (asked.push(asOf.toISOString()), { trend: 'increasing', change: 3, directionTrend: 'stable' })
    },
    forecastModelManager: {
      getBestModel: async () => 'm',
      getSnapshotForecast: async () => [13, 14, 15, 16, 17, 18, 19].map(hour => ({ hour, speed: 20 }))
    },
    forecastCollector: { getWaveHeight: async () => 0.5, calculateCorrectionFactor: () => 0.5 }
  }, { timestamp: new Date(NOW) }, { windSpeedKnots: 18, windGustKnots: 20, windDir: 90 });
  assert.deepEqual(asked, [NOW]);
  assert.deepEqual(result.forecast.map(p => [(p.at - at(NOW)) / HOUR, p.knots]), [[1, 10], [2, 10], [3, 10], [4, 10]]);
  assert.equal(result.measured.length, 1);
});

test('forecast correction weights the five-minute observation intervals evenly', async () => {
  const readings = [
    { timestamp: '2026-12-02T06:40:00.000Z', wind_speed_knots: 10 },
    { timestamp: '2026-12-02T06:45:00.000Z', wind_speed_knots: 16 },
    { timestamp: '2026-12-02T06:45:30.000Z', wind_speed_knots: 20 }
  ];
  await collectSummary({
    dbManager: {
      getDataInRange: async () => readings,
      calculateTrend: async () => ({ trend: 'insufficient_data' })
    },
    forecastModelManager: {
      getBestModel: async () => 'm',
      getSnapshotForecast: async () => [{ hour: 15, speed: 20 }]
    },
    forecastCollector: {
      getWaveHeight: async () => null,
      calculateCorrectionFactor: actual => {
        assert.deepEqual(actual.map(point => point.avg_speed), [10, 18]);
        return 1;
      }
    }
  }, { timestamp: NOW }, { windSpeedKnots: 18, windDir: 90 });
});

test('page text has no holes in any language', () => {
  for (const lang of ['en', 'ru', 'de', 'th']) {
    for (const over of [{}, { gust: null, wave: null, windDir: 270 }]) {
      const page = buildPage(describe(summary(over), lang), { pageUrl: 'https://x/a', imageUrl: 'https://x/b' });
      assert.doesNotMatch(page, /undefined|NaN|null|\[object/);
    }
  }
});

test('forecast failure leaves the measured part of the summary', async () => {
  const result = await collectSummary({
    dbManager: { getDataInRange: async () => [], calculateTrend: async () => ({ trend: 'insufficient_data' }) },
    forecastModelManager: { getBestModel: async () => { throw new Error('db down'); } }
  }, { timestamp: new Date(NOW) }, { windSpeedKnots: 18, windGustKnots: 20, windDir: 90 });
  assert.deepEqual(result.forecast, []);
});

test('page uses Bangkok time and absolute OG urls', () => {
  assert.deepEqual(bangkokDateHour(NOW), { date: '2026-12-02', hour: 14 });
  const page = buildPage(describe(summary(), 'ru'), { pageUrl: 'https://x/api/s/a', imageUrl: 'https://x/api/s/a/image' });
  assert.match(page, /property="og:site_name" content="Pak Nam Pran"/);
  assert.match(page, /property="og:description" content="2 декабря · 14:00"/);
  assert.match(page, /property="og:image" content="https:\/\/x\/api\/s\/a\/image"/);
});
