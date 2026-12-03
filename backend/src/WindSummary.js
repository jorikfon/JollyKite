// "Now + next hours" summary of one measurement, shared by the share card and the home screen:
// both show the same numbers and use the same chart renderer.

const HOUR = 60 * 60 * 1000;
export const SUMMARY_DB_TIMEOUT = 5000;
export const windUnitFactor = unit => unit === 'ms' ? 0.514444 : 1;
const SAMPLE_INTERVAL = 5 * 60 * 1000;
const isValidSpeed = speed => Number.isFinite(speed) && speed >= 0 && speed <= 200;

// Same steps as getWindColor() of the PWA charts: [from knots, colour]
export const SCALE = [
  [0, '#87CEEB'], [5, '#00CED1'], [10, '#00FF00'], [15, '#FFD700'],
  [20, '#FFA500'], [25, '#FF4500'], [30, '#8B0000']
];
export const windColor = knots => (SCALE.findLast(([from]) => knots >= from) ?? SCALE[0])[1];
// Dark red is invisible on navy: thin lines and small digits use a bright red from 30 kn
const inkColor = color => (color === '#8B0000' ? '#FF2D55' : color);

const bangkok = ms => new Date(ms + 7 * HOUR).toISOString();
const clock = ms => bangkok(ms).slice(11, 16);

function averageForCorrection(measurements) {
  const buckets = new Map();
  for (const { at, knots } of measurements) {
    const start = Math.floor(at / SAMPLE_INTERVAL) * SAMPLE_INTERVAL;
    if (!buckets.has(start)) buckets.set(start, { sum: 0, count: 0 });
    const bucket = buckets.get(start);
    bucket.sum += knots;
    bucket.count++;
  }
  return Array.from(buckets, ([start, { sum, count }]) =>
    ({ time: new Date(start).toISOString(), avg_speed: sum / count }));
}

/**
 * Build the summary for `row` before it is saved for sharing.
 * `wind` is the formatted (calibrated) row.
 */
export async function collectSummary({ dbManager, forecastModelManager, forecastCollector }, row, wind) {
  if (!isValidSpeed(wind.windSpeedKnots)) throw new Error('Invalid measured wind speed');
  const at = new Date(row.timestamp).getTime();
  const date = bangkok(at).slice(0, 10);
  const hour = Number(bangkok(at).slice(11, 13));

  const [today, trend, wave, snapshot] = await Promise.all([
    dbManager.getDataInRange('pak_nam_pran', `${date}T00:00:00+07:00`, new Date(at + 1).toISOString(), SUMMARY_DB_TIMEOUT),
    dbManager.calculateTrend('pak_nam_pran', new Date(at)),
    // Outside the 6:00-19:00 working window no wave is shown
    hour >= 6 && hour < 19 && forecastCollector ? forecastCollector.getWaveHeight(date, hour) : null,
    forecastModelManager
      ? forecastModelManager.getBestModel(SUMMARY_DB_TIMEOUT)
        .then(model => forecastModelManager.getSnapshotForecast(model, date, new Date(at)))
        // without a forecast the card still shows what is measured
        .catch(error => (console.warn('⚠ Forecast snapshot unavailable:', error.message), []))
      : []
  ]);
  const forecast = snapshot.filter(point => isValidSpeed(point.speed));
  const measurements = today
    .map(row => ({ at: new Date(row.timestamp).getTime(), knots: Number(row.wind_speed_knots) }))
    .filter(point => isValidSpeed(point.knots));

  // The same intraday correction as the "today" timeline (/wind/today/full)
  const factor = forecast.length && forecastCollector
    ? forecastCollector.calculateCorrectionFactor(
      averageForCorrection(measurements),
      forecast.map(f => ({ date: `${date}T${String(f.hour).padStart(2, '0')}:00:00+07:00`, speed: f.speed })))
    : 1;

  return {
    timestamp: new Date(at).toISOString(),
    speed: wind.windSpeedKnots,
    gust: wind.windGustKnots,
    windDir: wind.windDir,
    trendChange: trend.trend === 'insufficient_data' || !Number.isFinite(trend.change) ? null : trend.change,
    direction: ['stable', 'variable', 'changing'].includes(trend.directionTrend) ? trend.directionTrend : null,
    wave,
    measured: measurements.filter(p => p.at >= at - 2 * HOUR),
    forecast: forecast
      .map(f => ({ at: Date.parse(`${date}T00:00:00+07:00`) + f.hour * HOUR, knots: f.speed * factor }))
      .filter(p => p.at > at && p.at <= at + 4 * HOUR)
      .slice(0, 4)
  };
}

function zeroBasedScale(peakKnots, factor) {
  // Leave space above the peaks for forecast labels and use readable steps in the displayed unit.
  const top = Math.max(3, (peakKnots + Math.max(3, peakKnots * 0.15)) * factor);
  const targetStep = top / 3;
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const step = [1, 2, 3, 5, 10].find(value => value >= targetStep / magnitude) * magnitude;
  return { step, intervals: Math.max(2, Math.ceil(top / step)) };
}

/** SVG fragment: last 2 hours measured (solid), next hours forecast (dashed, with values). No words. */
export function buildChart(summary, { x, y, w, h, id, factor = 1, zeroBased = false }) {
  const now = Date.parse(summary.timestamp);
  const start = now - 2 * HOUR;
  const end = summary.forecast.at(-1)?.at ?? now;
  const current = { at: now, knots: summary.speed };
  const measured = [...summary.measured.filter(p => p.at < now), current];
  const values = [...measured, ...summary.forecast].map(p => p.knots);
  const peak = Math.max(...values);
  const scale = zeroBased ? zeroBasedScale(peak, factor) : null;
  const low = scale ? 0 : Math.max(0, Math.floor((Math.min(...values) - 2) / 5) * 5);
  const high = scale ? (scale.intervals * scale.step) / factor : Math.max(low + 10, Math.ceil((peak + 3) / 5) * 5);

  const px = at => +(x + w * (at - start) / (end - start)).toFixed(1);
  const py = knots => +(y + h - h * (knots - low) / (high - low)).toFixed(1);
  const offset = knots => Math.min(Math.max((knots - low) / (high - low), 0), 1).toFixed(3);
  const text = (tx, ty, size, content, extra) =>
    `<text x="${tx}" y="${ty}" font-size="${size}" ${extra}>${content}</text>`;

  // Line colour follows its height, i.e. the speed
  const stops = SCALE.map(([from, color], i) => {
    const to = SCALE[i + 1]?.[0] ?? from + 10;
    return `<stop offset="${offset(from + 1)}" stop-color="${inkColor(color)}"/><stop offset="${offset(to - 1)}" stop-color="${inkColor(color)}"/>`;
  }).join('');
  let svg = `<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="0" y1="${y + h}" x2="0" y2="${y}">${stops}</linearGradient>`;

  const gridLine = (knots, opacity = 0.12) => {
    const row = py(knots);
    return `<line x1="${x}" y1="${row}" x2="${x + w}" y2="${row}" stroke="#fff" stroke-opacity="${opacity}"/>`;
  };
  if (scale) {
    for (let i = 0; i <= scale.intervals; i++) {
      const value = i * scale.step;
      const knots = value / factor;
      svg += gridLine(knots, i === 0 ? 0.45 : 0.12);
      svg += text(x - 12, py(knots) + 7, 20, value, 'text-anchor="end" fill-opacity="0.82"');
    }
  } else {
    const gridStep = Math.max(5, Math.ceil((high - low) / 50) * 5);
    for (let i = 1; i < 10 && low + i * gridStep < high; i++) {
      svg += gridLine(low + i * gridStep);
    }
  }
  svg += `<line x1="${px(now)}" y1="${y}" x2="${px(now)}" y2="${y + h}" stroke="#fff" stroke-opacity="0.4" stroke-dasharray="4 5"/>`;

  // A station gap over 20 minutes breaks the line instead of inventing data
  const segments = [];
  measured.forEach((p, i) => {
    if (i === 0 || p.at - measured[i - 1].at > HOUR / 3) segments.push([]);
    segments.at(-1).push(`${px(p.at)},${py(p.knots)}`);
  });
  const line = (points, extra) =>
    `<polyline points="${points.join(' ')}" fill="none" stroke="url(#${id})" stroke-linejoin="round" stroke-linecap="round" ${extra}/>`;
  svg += segments.map(points => line(points, 'stroke-width="7"')).join('');

  if (summary.forecast.length) {
    svg += line([current, ...summary.forecast].map(p => `${px(p.at)},${py(p.knots)}`), 'stroke-width="5" stroke-dasharray="12 12"');
  }
  summary.forecast.forEach((p, i) => {
    const anchor = i === summary.forecast.length - 1 ? 'end' : 'middle';
    const color = inkColor(windColor(p.knots));
    svg += `<circle cx="${px(p.at)}" cy="${py(p.knots)}" r="7" fill="${color}"/>`
      + text(px(p.at), py(p.knots) - 18, 32, Math.round(p.knots * factor), `text-anchor="${anchor}" font-weight="bold" fill="${color}"`)
      + text(px(p.at), y + h + 36, 22, clock(p.at), `text-anchor="${anchor}" fill="#fff" fill-opacity="0.75"`);
  });
  svg += `<circle cx="${px(now)}" cy="${py(summary.speed)}" r="11" fill="${windColor(summary.speed)}" stroke="#fff" stroke-width="3"/>`;

  svg += text(x, y + h + 36, 22, clock(start), 'fill="#fff" fill-opacity="0.75"');
  // The measurement time is in the header too, so drop it when the first forecast label is too close
  if (!summary.forecast.length || px(summary.forecast[0].at) - px(now) >= 70) {
    svg += text(px(now), y + h + 36, 22, clock(now),
      `text-anchor="${summary.forecast.length ? 'middle' : 'end'}" font-weight="bold" fill="#fff"`);
  }
  return svg;
}
