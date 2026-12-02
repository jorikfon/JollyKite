import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { DatabaseManager } from '../src/DatabaseManager.js';
import { ForecastModelManager } from '../src/ForecastModelManager.js';

// Только явно выбранная локальная тестовая БД; никаких соединений с рабочей БД.
const connectionString = process.env.TEST_DATABASE_URL;
if (connectionString && !['127.0.0.1', 'localhost'].includes(new URL(connectionString).hostname)) {
  throw new Error('TEST_DATABASE_URL должен указывать на локальную тестовую БД');
}

async function database(t) {
  const client = new pg.Client({ connectionString });
  await client.connect();
  t.after(() => client.end());
  await client.query(`CREATE TEMP TABLE wind_data (
    timestamp TIMESTAMPTZ NOT NULL, station_id TEXT NOT NULL,
    wind_speed_knots DOUBLE PRECISION NOT NULL, wind_gust_knots DOUBLE PRECISION,
    max_gust_knots DOUBLE PRECISION, wind_direction INTEGER NOT NULL,
    wind_direction_avg INTEGER, temperature DOUBLE PRECISION, humidity DOUBLE PRECISION,
    pressure DOUBLE PRECISION, UNIQUE(station_id, timestamp)
  )`);
  const db = new DatabaseManager(client);
  const now = Date.now();
  t.mock.method(Date, 'now', () => now);
  for (let minutes = 0; minutes < 60; minutes += 5) {
    await db.insertWindData({
      timestamp: new Date(now - minutes * 60000).toISOString(),
      windSpeedKnots: minutes < 30 ? 20 : 10, windGustKnots: 22,
      maxGustKnots: 25, windDir: minutes >= 15 && minutes < 30 ? 270 : 90,
      windDirAvg: 90, temperature: 85, humidity: 65, pressure: 29.8
    });
  }
  // Плотная серия не должна превратить «последние 30 мин» в последние 3 минуты.
  for (let seconds = 30; seconds <= 180; seconds += 30) {
    await db.insertWindData({
      timestamp: new Date(now - seconds * 1000).toISOString(),
      windSpeedKnots: 20, windGustKnots: 22, maxGustKnots: 25,
      windDir: 90, windDirAvg: 90, temperature: 85, humidity: 65, pressure: 29.8
    });
  }
  return db;
}

test('плотный сбор не сжимает выборку для push до последних секунд', { skip: !connectionString }, async t => {
  const db = await database(t);
  const measurements = await db.getLastMeasurements(3);
  assert.equal(measurements.length, 3);
  assert.ok(measurements[2].timestamp - measurements[0].timestamp >= 5 * 60000);
  assert.equal(new Set(measurements.map(m => Math.floor(m.timestamp.getTime() / 300000))).size, 3);
});

test('тренд сравнивает два получасовых окна независимо от частоты сбора', { skip: !connectionString }, async t => {
  const db = await database(t);
  const trend = await db.calculateTrend();
  assert.equal(trend.trend, 'increasing_strong');
  assert.equal(trend.currentSpeed, 20);
  assert.equal(trend.previousSpeed, 10);
  assert.equal(trend.percentChange, 100);
});

test('частые отсчёты не скрывают изменение направления за полчаса', { skip: !connectionString }, async t => {
  const db = await database(t);
  const stability = await db.calculateDirectionStability();
  assert.equal(stability.directionTrend, 'changing');
  assert.ok(stability.directionSpread >= 30);
});

test('выборка «на момент измерения» не видит более поздних отсчётов', { skip: !connectionString }, async t => {
  const db = await database(t);
  assert.equal((await db.getLatestData('pak_nam_pran', 5000)).wind_speed_knots, 20);
  const asOf = new Date(Date.now() - 31 * 60000);
  const measurements = await db.getLastMeasurements(3, 'pak_nam_pran', asOf);
  assert.equal(measurements.length, 3);
  assert.ok(measurements.every(m => m.timestamp <= asOf && m.wind_speed_knots === 10));
  assert.equal((await db.calculateDirectionStability('pak_nam_pran', asOf)).directionTrend, 'stable');
});

test('сохранённая сводка переживает повторную подготовку ссылки', { skip: !connectionString }, async t => {
  const db = await database(t);
  await db.pool.query(`CREATE TEMP TABLE wind_share_summaries (
    timestamp TIMESTAMPTZ, wind_direction INTEGER, summary JSONB NOT NULL, PRIMARY KEY (timestamp, wind_direction)
  )`);
  const timestamp = new Date();
  const first = { timestamp: timestamp.toISOString(), speed: 18 };
  const corrected = { ...first, windDir: 270 };
  assert.deepEqual(await db.saveShareSummary(timestamp, 90, first), first);
  assert.deepEqual(await db.saveShareSummary(timestamp, 90, { ...first, speed: 20 }), first);
  assert.deepEqual(await db.saveShareSummary(timestamp, 270, corrected), corrected);
  assert.deepEqual(await db.getShareSummary(timestamp, 90), first);
  assert.deepEqual(await db.getShareSummary(timestamp, 270), corrected);

  await db.cleanupShareSummaries(new Date(timestamp.getTime() + 1));
  assert.equal(await db.getShareSummary(timestamp, 90), null);
});

test('снимок прогноза сохраняется целиком и использует часы Бангкока', { skip: !connectionString }, async t => {
  const db = await database(t);
  await db.pool.query(`CREATE TEMP TABLE forecast_snapshots (
    snapshot_time TIMESTAMPTZ, model_id TEXT, target_date DATE, target_hour INTEGER,
    speed DOUBLE PRECISION NOT NULL, gust DOUBLE PRECISION, direction INTEGER
  )`);
  const data = [
    { date: '2026-12-02T08:00:00.000Z', speed: 18, gust: 24, direction: 90 },
    { date: '2026-12-02T09:00:00.000Z', speed: 20, gust: 25, direction: 90 }
  ];
  const modelManager = new ForecastModelManager(db.pool, { fetchWindForecast: async () => data });
  modelManager.models = [{ id: 'test', name: 'Test' }];
  await modelManager.saveForcastSnapshots();
  const asOf = new Date(Date.now() + 1000);
  assert.deepEqual(await modelManager.getSnapshotForecast('test', '2026-12-02', asOf),
    [{ hour: 15, speed: 18 }, { hour: 16, speed: 20 }]);

  data[1].speed = null;
  await assert.rejects(modelManager.saveForcastSnapshots(), { code: '23502' });
  const { rows: [row] } = await db.pool.query('SELECT COUNT(*)::int AS count FROM forecast_snapshots');
  assert.equal(row.count, 2);
});
