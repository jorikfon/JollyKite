// Share card: text line, SVG/PNG image and OG page for one wind measurement.
// All languages use the same saved summary for a measurement and calibrated direction.
import fs from 'fs';
import { SCALE, buildChart, windColor, windUnitFactor } from './WindSummary.js';

let botanical = '';
try {
  botanical = fs.readFileSync(new URL('../../frontend/images/wind-card-botanical.svg', import.meta.url), 'utf8');
} catch (error) {
  console.warn('⚠ Share card artwork unavailable:', error.code);
}
const gustIcon = 'M3 8h13a2.5 2.5 0 1 0-2.5-2.5M2 12h18a2 2 0 1 0-2-2M4 16h11a2.5 2.5 0 1 1-2.5 2.5';
const trendIcon = 'M12 20V4m-6 6 6-6 6 6';
const waveIcon = 'M2 8c4-5 6 5 10 0s6 5 10 0M2 15c4-5 6 5 10 0s6 5 10 0';

const TEXTS = {
  en: {
    locale: 'en-GB', now: 'now', kn: 'kn', gust: 'gusts', wave: 'wave', m: 'm', open: 'Live wind',
    gustLine: (v, unit) => `Gusts up to ${v} ${unit}`, trend: (v, unit) => `${v} ${unit} in 30 min`, flat: 'No change in 30 min',
    stable: 'Direction steady', variable: 'Direction variable', changing: 'Direction shifting',
    offshore: 'Offshore wind', dangerous: 'Dangerously strong wind'
  },
  ru: {
    locale: 'ru-RU', now: 'сейчас', kn: 'уз', ms: 'м/с', gust: 'порывы', wave: 'волна', m: 'м', open: 'Живой ветер',
    gustLine: (v, unit) => `Порывы до ${v} ${unit}`, trend: (v, unit) => `${v} ${unit} за 30 мин`, flat: 'Без изменений за 30 мин',
    stable: 'Направление держится', variable: 'Направление переменное', changing: 'Направление меняется',
    offshore: 'Ветер от берега', dangerous: 'Опасно сильный ветер'
  },
  de: {
    locale: 'de-DE', now: 'jetzt', kn: 'kn', gust: 'Böen', wave: 'Welle', m: 'm', open: 'Wind live',
    gustLine: (v, unit) => `Böen bis ${v} ${unit}`, trend: (v, unit) => `${v} ${unit} in 30 Min.`, flat: '30 Min. unverändert',
    stable: 'Richtung stabil', variable: 'Richtung wechselhaft', changing: 'Richtung dreht',
    offshore: 'Ablandiger Wind', dangerous: 'Gefährlich starker Wind'
  },
  th: {
    locale: 'th-TH', now: 'ตอนนี้', kn: 'นอต', gust: 'กระโชก', wave: 'คลื่น', m: 'ม.', open: 'ลมสด',
    gustLine: (v, unit) => `กระโชกถึง ${v} ${unit}`, trend: (v, unit) => `${v} ${unit} ใน 30 นาที`, flat: 'คงที่ใน 30 นาที',
    stable: 'ทิศลมนิ่ง', variable: 'ทิศลมแปรปรวน', changing: 'ทิศลมเปลี่ยน',
    offshore: 'ลมพัดออกจากฝั่ง', dangerous: 'ลมแรงอันตราย'
  }
};
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const EXTREME_WIND_KNOTS = 30;

export const pickLang = lang => (Object.hasOwn(TEXTS, lang) ? lang : 'en');

// Keep the original URL for knots. The metric suffix also separates preview caches.
export const makeId = (lang, timestamp, direction, unit) =>
  `${pickLang(lang)}-${new Date(timestamp).getTime().toString(36)}-${direction.toString(36)}${unit === 'ms' ? '-ms' : ''}`;

export function parseId(id) {
  const match = /^(en|ru|de|th)-([0-9a-z]{1,10})-([0-9a-z]{1,2})(-ms)?$/.exec(id);
  if (!match) return null;
  const timestamp = parseInt(match[2], 36);
  const direction = parseInt(match[3], 36);
  const unit = match[4] ? 'ms' : 'knots';
  return direction <= 360 && makeId(match[1], timestamp, direction, unit) === id
    ? { lang: match[1], timestamp, direction, unit }
    : null;
}

/** Bangkok calendar date and hour of a measurement. */
export function bangkokDateHour(timestamp) {
  const local = new Date(new Date(timestamp).getTime() + 7 * 60 * 60 * 1000).toISOString();
  return { date: local.slice(0, 10), hour: Number(local.slice(11, 13)) };
}

// Same shore ranges as WindUtils.js / WindSafetyService.swift
function shore(direction, speed) {
  const offshore = direction >= 225 && direction <= 315;
  const onshore = direction >= 45 && direction <= 135;
  const extreme = speed > EXTREME_WIND_KNOTS;
  return {
    type: offshore ? 'offshore' : onshore ? 'onshore' : 'sideshore',
    extreme,
    mark: offshore || extreme ? 'danger' : onshore && speed >= 5 ? 'ok' : null
  };
}

/** Everything the text and the image show, already localized. `summary` is collectSummary() output. */
export function describe(summary, lang, unit) {
  const t = TEXTS[pickLang(lang)];
  const factor = windUnitFactor(unit);
  const unitLabel = unit === 'ms' ? (t.ms ?? 'm/s') : t.kn;
  const date = new Date(summary.timestamp);
  const format = options => new Intl.DateTimeFormat(t.locale, { timeZone: 'Asia/Bangkok', ...options }).format(date);
  const change = summary.trendChange == null ? null : Math.round(summary.trendChange * factor);
  return {
    t,
    summary,
    factor,
    unitLabel,
    time: format({ hour: '2-digit', minute: '2-digit' }),
    day: format({ day: 'numeric', month: 'long' }),
    speed: Math.round(summary.speed * factor),
    gust: summary.gust == null ? null : Math.round(summary.gust * factor),
    ...shore(summary.windDir, summary.speed),
    rise: Math.sign(change ?? 0),
    trend: change == null ? null : change === 0 ? t.flat : t.trend(change > 0 ? `+${change}` : `−${-change}`, unitLabel),
    steadiness: summary.direction && t[summary.direction],
    wave: summary.wave == null ? null
      : `${t.wave} ~${summary.wave.toLocaleString(t.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${t.m}`
  };
}

/** "Pak Nam Pran now: 18 kn, gusts 24, onshore ✅, wave ~0.5 m" */
export function shareLine(card, when) {
  const mark = { ok: ' ✅', danger: ' ⚠️' }[card.mark] || '';
  const parts = [
    `${card.speed} ${card.unitLabel}`,
    card.gust != null && `${card.t.gust} ${card.gust}`,
    `${card.type}${mark}`,
    card.extreme && card.t.dangerous,
    card.wave
  ].filter(Boolean);
  return `Pak Nam Pran ${when}: ${parts.join(', ')}`;
}

const escapeXml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

const safetyWarnings = card => [
  card.type === 'offshore' && card.t.offshore,
  card.extreme && card.t.dangerous
].filter(Boolean);

function speedBar(x, y, w, knots, factor) {
  const max = 33;
  const stops = SCALE.map(([from, color], i) => {
    const to = SCALE[i + 1]?.[0] ?? max;
    return `<stop offset="${Math.min(from + 1, max) / max}" stop-color="${color}"/><stop offset="${(to - 1) / max}" stop-color="${color}"/>`;
  }).join('');
  const marker = x + w * Math.min(knots, max) / max;
  return `<linearGradient id="bar">${stops}</linearGradient>`
    + `<rect x="${x}" y="${y}" width="${w}" height="18" rx="9" fill="url(#bar)"/>`
    + `<rect x="${marker - 3}" y="${y - 6}" width="6" height="30" rx="3" fill="#fff" stroke="#1A3A52"/>`
    + [0, 10, 20, 30].map(v =>
      `<text x="${x + w * v / max}" y="${y + 44}" font-size="18" text-anchor="middle" fill-opacity="0.75">${Math.round(v * factor)}</text>`).join('');
}

export function buildSvg(card) {
  const text = (x, y, size, content, extra = '') =>
    `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${escapeXml(content)}</text>`;
  // From 30 kn the scale is dark red: white digits on a red plate stay readable
  const knots = Math.round(card.summary.speed);
  const extreme = knots >= 30;
  const plate = extreme ? '<rect x="28" y="96" width="320" height="118" rx="18" fill="#8B0000"/>' : '';
  const details = [card.steadiness, card.wave].filter(Boolean).join(' · ');
  const lines = [
    card.gust != null && [card.t.gustLine(card.gust, card.unitLabel), 30, gustIcon, 'font-weight="bold"'],
    card.trend && [card.trend, 28, card.rise && trendIcon, '', card.rise < 0],
    details && [details.charAt(0).toUpperCase() + details.slice(1), 26, waveIcon]
  ].filter(Boolean).map(([content, size, icon, extra, flip], i) => {
    const y = 138 + i * 46;
    const path = icon ? `<path d="${icon}" transform="translate(600 ${y - 21})${flip ? ' rotate(180 12 12)' : ''}" fill="none" stroke="#fff" stroke-opacity="0.78" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"/>` : '';
    return path + text(636, y, size, content, extra);
  }).join('');
  const warningLines = safetyWarnings(card);
  const warningHeight = warningLines.length === 2 ? 68 : 54;
  const warning = warningLines.length
    ? `<rect x="600" y="256" width="440" height="${warningHeight}" rx="14" fill="#fff"/>`
      + '<path d="M632 270 L645 294 L619 294 Z" fill="none" stroke="#8B0000" stroke-width="4" stroke-linejoin="round"/>'
      + '<path d="M632 279v6M632 289v1" stroke="#8B0000" stroke-width="3" stroke-linecap="round"/>'
      + warningLines.map((label, i) =>
        text(660, (warningLines.length === 2 ? 283 : 293) + i * 29, 27, label, 'font-weight="bold" fill="#8B0000"')).join('')
    : '';
  const chartX = 108;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Noto Sans, Noto Sans Thai" fill="#fff">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#357689"/><stop offset="1" stop-color="#225769"/></linearGradient></defs>
<rect width="1200" height="630" rx="24" fill="url(#bg)"/>
<rect width="1200" height="630" rx="24" fill="#fff" fill-opacity="0.15"/>
<g transform="translate(828 8)">${botanical}</g>
${text(40, 62, 38, 'Pak Nam Pran', 'font-weight="bold"')}
${text(1160, 62, 28, `${card.day} · ${card.time}`, 'text-anchor="end" font-weight="bold"')}
${plate}
<text x="40" y="200" font-size="122" font-weight="bold" fill="${extreme ? '#fff' : windColor(knots)}">${card.speed}<tspan font-size="42" dx="10" fill="#fff">${escapeXml(card.unitLabel)}</tspan></text>
${speedBar(40, 224, 460, knots, card.factor)}
${lines}
${warning}
${text(chartX - 12, 320, 20, card.unitLabel, 'text-anchor="end" fill-opacity="0.82"')}
${buildChart(card.summary, { x: chartX, y: 340, w: 1160 - chartX, h: 215, id: 'line', factor: card.factor })}
${text(1160, 620, 20, 'pnp.miko.ru', 'text-anchor="end" fill-opacity="0.6"')}
</svg>`;
  // resvg ignores the weight when it falls back to another font, so Thai runs name theirs
  return svg.replace(/[\u0e00-\u0e7f]+/g, '<tspan font-family="Noto Sans Thai">$&</tspan>');
}

// Alpine packages font-noto + font-noto-thai (Dockerfile); elsewhere (dev) system fonts.
const FONT_FILES = ['NotoSans-Regular', 'NotoSans-Bold', 'NotoSansThai-Regular', 'NotoSansThai-Bold']
  .map(name => `/usr/share/fonts/noto/${name}.ttf`)
  .filter(file => fs.existsSync(file));

// One render at a time: parallel renders of this public route OOM-killed the 256 MB container.
// shortcut: renders queue in one process, pre-render per measurement if real traffic hits the limit
const MAX_QUEUED = 20;
let queue = Promise.resolve();
let queued = 0;

export function renderPng(svg) {
  if (queued >= MAX_QUEUED) return Promise.reject(new Error('Render queue is full'));
  queued++;
  const result = queue.then(() => render(svg));
  queue = result.catch(() => {}).then(() => { queued--; });
  return result;
}

async function render(svg) {
  const { renderAsync } = await import('@resvg/resvg-js');
  const image = await renderAsync(svg, {
    font: {
      fontFiles: FONT_FILES,
      loadSystemFonts: FONT_FILES.length === 0,
      defaultFontFamily: 'Noto Sans'
    }
  });
  return image.asPng();
}

export function buildPage(card, { pageUrl, imageUrl }) {
  const title = escapeXml(`${card.speed} ${card.unitLabel}`);
  const details = [card.day, card.time, ...safetyWarnings(card)];
  if (card.summary.gust > EXTREME_WIND_KNOTS) {
    details.push(card.t.gustLine(card.gust, card.unitLabel));
  }
  const description = escapeXml(details.join(' · '));
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta property="og:type" content="website">
<meta property="og:site_name" content="Pak Nam Pran">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:url" content="${escapeXml(pageUrl)}">
<meta property="og:image" content="${escapeXml(imageUrl)}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
</head>
<body>
<a href="/?s=1">${escapeXml(card.t.open)} →</a>
<!-- script, not a 302: messenger crawlers follow redirects and would lose the tags above -->
<script>location.replace('/?s=1')</script>
</body>
</html>`;
}
