// Share card: text line, SVG/PNG image and OG page for one wind measurement.
// Stateless: the link id is "<lang>-<measurement time>", so there is nothing to store or forge.
import fs from 'fs';

const TEXTS = {
  en: { locale: 'en-GB', now: 'now', kn: 'kn', gust: 'gusts', wave: 'wave', m: 'm', open: 'Live wind' },
  ru: { locale: 'ru-RU', now: 'сейчас', kn: 'уз', gust: 'порывы', wave: 'волна', m: 'м', open: 'Живой ветер' },
  de: { locale: 'de-DE', now: 'jetzt', kn: 'kn', gust: 'Böen', wave: 'Welle', m: 'm', open: 'Wind live' },
  th: { locale: 'th-TH', now: 'ตอนนี้', kn: 'นอต', gust: 'กระโชก', wave: 'คลื่น', m: 'ม.', open: 'ลมสด' }
};
const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export const pickLang = lang => (Object.hasOwn(TEXTS, lang) ? lang : 'en');

export const makeId = (lang, timestamp) =>
  `${pickLang(lang)}-${Math.floor(new Date(timestamp).getTime() / 1000).toString(36)}`;

export function parseId(id) {
  const match = /^(en|ru|de|th)-([0-9a-z]{1,8})$/.exec(id);
  return match && { lang: match[1], seconds: parseInt(match[2], 36) };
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
  return {
    type: offshore ? 'offshore' : onshore ? 'onshore' : 'sideshore',
    mark: offshore || speed > 30 ? 'danger' : onshore && speed >= 5 ? 'ok' : null
  };
}

/** Everything the text and the image show, already localized. `wind` is formatWindData() output. */
export function describe(wind, wave, lang) {
  const t = TEXTS[pickLang(lang)];
  const date = new Date(wind.timestamp);
  const format = options => new Intl.DateTimeFormat(t.locale, { timeZone: 'Asia/Bangkok', ...options }).format(date);
  return {
    t,
    time: format({ hour: '2-digit', minute: '2-digit' }),
    day: format({ day: 'numeric', month: 'long' }),
    speed: Math.round(wind.windSpeedKnots),
    gust: wind.windGustKnots == null ? null : Math.round(wind.windGustKnots),
    direction: wind.windDir,
    cardinal: CARDINALS[Math.round(wind.windDir / 45) % 8],
    ...shore(wind.windDir, wind.windSpeedKnots),
    wave: wave == null ? null
      : `${t.wave} ~${wave.toLocaleString(t.locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} ${t.m}`
  };
}

/** "Pak Nam Pran now: 18 kn, gusts 24, onshore ✅, wave ~0.5 m" */
export function shareLine(card, when) {
  const mark = { ok: ' ✅', danger: ' ⚠️' }[card.mark] || '';
  const parts = [
    `${card.speed} ${card.t.kn}`,
    card.gust != null && `${card.t.gust} ${card.gust}`,
    `${card.type}${mark}`,
    card.wave
  ].filter(Boolean);
  return `Pak Nam Pran ${when}: ${parts.join(', ')}`;
}

const escapeXml = value => String(value).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export function buildSvg(card) {
  const color = { ok: '#22c55e', danger: '#f97316' }[card.mark] || '#facc15';
  const text = (x, y, size, content, extra = '') =>
    `<text x="${x}" y="${y}" font-size="${size}" ${extra}>${escapeXml(content)}</text>`;
  const details = [card.gust != null && `${card.t.gust} ${card.gust} ${card.t.kn}`, card.wave]
    .filter(Boolean).join('  ·  ');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630" font-family="Noto Sans, Noto Sans Thai" fill="#fff">
<defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2C5F7E"/><stop offset="1" stop-color="#1A3A52"/></linearGradient></defs>
<rect width="1200" height="630" fill="url(#bg)"/>
${text(70, 105, 56, 'Pak Nam Pran', 'font-weight="bold"')}
${text(1130, 105, 36, `${card.day}, ${card.time}`, 'text-anchor="end" opacity="0.75"')}
<text x="70" y="345" font-size="220" font-weight="bold">${card.speed}<tspan font-size="64" font-weight="normal" dx="20">${escapeXml(card.t.kn)}</tspan></text>
<circle cx="940" cy="280" r="130" fill="#fff" fill-opacity="0.1"/>
<path d="M940 175 L1000 340 L940 305 L880 340 Z" fill="${color}" transform="rotate(${(card.direction + 180) % 360} 940 280)"/>
${text(940, 465, 48, `${card.cardinal} ${card.direction}°`, 'text-anchor="middle"')}
${text(70, 440, 48, details)}
<rect x="70" y="490" width="360" height="76" rx="38" fill="${color}"/>
${text(250, 541, 42, card.type, 'text-anchor="middle" font-weight="bold" fill="#0f172a"')}
${text(1130, 590, 30, 'pnp.miko.ru', 'text-anchor="end" opacity="0.6"')}
</svg>`;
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
  const title = escapeXml(shareLine(card, card.time));
  const description = escapeXml(`${card.day} · ${card.t.open}`);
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
