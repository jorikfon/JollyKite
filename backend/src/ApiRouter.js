import express from 'express';
import fs from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import * as share from './ShareCard.js';
import { SUMMARY_DB_TIMEOUT, buildChart, collectSummary, windUnitFactor } from './WindSummary.js';

// Absolute origin for share links and og:image; nginx hides the real scheme behind Caddy
const PUBLIC_URL = process.env.PUBLIC_URL || 'https://pnp.miko.ru';

function isShareTime(timestamp) {
  const age = Date.now() - timestamp;
  return age >= 0 && age < share.MAX_AGE_MS;
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Read version from single source of truth
let appVersion = '0.0.0';
try {
  const versionData = JSON.parse(
    fs.readFileSync(path.join(__dirname, '../../frontend/version.json'), 'utf8')
  );
  appVersion = versionData.version;
} catch (e) {
  console.warn('Could not read version.json:', e.message);
}

/**
 * ApiRouter - defines all API endpoints for frontend
 */
export class ApiRouter {
  constructor(dbManager, archiveManager, windCollector, notificationManager, forecastCollector, calibrationManager, forecastModelManager, stations = [], historyImporter = null, backtestImporter = null) {
    this.dbManager = dbManager;
    this.archiveManager = archiveManager;
    this.windCollector = windCollector;
    this.notificationManager = notificationManager;
    this.forecastCollector = forecastCollector;
    this.calibrationManager = calibrationManager;
    this.forecastModelManager = forecastModelManager;
    this.stations = stations;
    this.historyImporter = historyImporter;
    this.backtestImporter = backtestImporter;
    this.router = express.Router();
    this.sseClients = []; // Connected SSE clients
    this.shareImages = new Map(); // share id -> Promise<PNG>
    this.summaries = new Map(); // time and calibrated direction -> { created, summary }
    this.windCollector.on('primaryUpdate', () => {
      this.broadcastLatestWindData().catch(error => {
        console.error('✗ Ошибка рассылки обновления ветра:', error.message);
      });
    });
    this.setupRoutes();
  }

  /**
   * Broadcast new wind data to all connected SSE clients
   */
  broadcastWindUpdate(windData, trend) {
    const message = JSON.stringify({
      type: 'wind_update',
      data: windData,
      trend: trend,
      timestamp: new Date().toISOString()
    });

    this.sseClients = this.sseClients.filter(client => {
      try {
        client.write(`data: ${message}\n\n`);
        return true;
      } catch (error) {
        return false; // Remove dead clients
      }
    });

    if (this.sseClients.length > 0) {
      console.log(`📡 Broadcast to ${this.sseClients.length} client(s)`);
    }
  }

  async broadcastLatestWindData() {
    const data = await this.dbManager.getLatestData();
    if (!data) return;
    const trend = await this.dbManager.calculateTrend();
    this.broadcastWindUpdate(this.formatWindData(data), trend);
  }

  /** Cached: every client asks for it on every new reading. */
  getSummary(row, wind = this.formatWindData(row)) {
    const key = `${new Date(row.timestamp).getTime()}-${wind.windDir}`;
    let entry = this.summaries.get(key);
    // 5 minutes, so a temporary wave or snapshot miss does not stick to this measurement
    if (!entry || Date.now() - entry.created > 5 * 60 * 1000) {
      entry = { created: Date.now(), summary: this.loadSummary(row, wind) };
      entry.summary.catch(() => {
        if (this.summaries.get(key) === entry) this.summaries.delete(key);
      });
      this.summaries.set(key, entry);
      if (this.summaries.size > 40) this.summaries.delete(this.summaries.keys().next().value);
    }
    return entry.summary;
  }

  async loadSummary(row, wind) {
    return await this.dbManager.getShareSummary(row.timestamp, wind.windDir)
      ?? collectSummary(this, row, wind);
  }

  async findShareCard({ timestamp, lang, direction, unit }) {
    const summary = await this.dbManager.getShareSummary(new Date(timestamp), direction);
    return summary ? share.describe(summary, lang, unit) : null;
  }

  setupShareRoutes() {
    const readings = new Map();
    let lookup = null;
    let liveRequests = 0;
    const busy = res => res.setHeader('Retry-After', '2').status(503).end();
    // Only the current reading can start work; historical links read their saved summary.
    const withReading = (handler, message) => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const at = req.query.at;
      const latest = req.method !== 'POST' && at === undefined;
      if (!latest && (typeof at !== 'string' || !/^\d{13}$/.test(at) || !isShareTime(Number(at)))) {
        return res.status(404).json({ error: 'No wind data available' });
      }
      if (liveRequests >= 128) return busy(res);
      liveRequests++;
      let key;
      let work;
      try {
        lookup ??= this.dbManager.getLatestData('pak_nam_pran', SUMMARY_DB_TIMEOUT).finally(() => { lookup = null; });
        const row = await lookup;
        if (!row) return res.status(404).json({ error: 'No wind data available' });
        key = String(new Date(row.timestamp).getTime());
        if (!latest && at !== key) {
          return res.status(409).json({ error: 'Displayed wind measurement is no longer current' });
        }
        const existing = readings.get(key);
        if (!existing && readings.size >= 8) return busy(res);
        work = existing ?? { requests: 0, saved: new Map() };
        readings.set(key, work);
        work.requests++;
        await handler(req, res, row, work);
      } catch (error) {
        console.error(message, error.message);
        res.status(500).json({ error: message });
      } finally {
        liveRequests--;
        if (work && --work.requests === 0) readings.delete(key);
      }
    };
    // A preview burst must leave room for people viewing or sharing the live wind.
    let pendingPreviews = 0;
    const preview = handler => async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      if (pendingPreviews >= 4) return busy(res);
      pendingPreviews++;
      try {
        await handler(req, res);
      } finally {
        pendingPreviews--;
      }
    };

    // Top block of the home screen: the same data and chart as the share card
    this.router.get('/wind/summary', withReading(async (req, res, row) => {
      const summary = await this.getSummary(row);
      const factor = windUnitFactor(req.query.unit);
      const { timestamp, trendChange, direction, wave } = summary;
      res.json({
        timestamp, trendChange, direction, wave,
        chart: `<svg viewBox="0 0 550 240" width="100%" aria-hidden="true">${
          buildChart(summary, { x: 50, y: 26, w: 488, h: 172, id: 'windLine', factor })}</svg>`
      });
    }, 'Summary unavailable'));

    // Prepare a stable link before opening the native share sheet.
    this.router.post('/share', withReading(async (req, res, row, work) => {
      const wind = this.formatWindData(row);
      const dir = wind.windDir;
      if (req.query.dir !== String(dir) || !Number.isInteger(dir) || dir < 0 || dir > 360) {
        return res.status(409).json({ error: 'Displayed wind direction no longer matches' });
      }
      if (!work.saved.has(dir)) {
        const saved = this.getSummary(row, wind).then(summary => this.dbManager.saveShareSummary(row.timestamp, dir, summary));
        work.saved.set(dir, saved);
      }
      const lang = share.pickLang(req.query.lang);
      const unit = req.query.unit === 'ms' ? 'ms' : 'knots';
      const card = share.describe(await work.saved.get(dir), lang, unit);
      res.json({
        title: 'Pak Nam Pran',
        text: share.shareLine(card, `${card.day} · ${card.time}`),
        url: `${PUBLIC_URL}/api/s/${share.makeId(lang, row.timestamp, dir, unit)}`
      });
    }, 'Share unavailable'));

    // Landing page with OG tags (under /api so the production nginx needs no change)
    this.router.get('/s/:id', preview(async (req, res) => {
      try {
        const parsed = share.parseId(req.params.id);
        if (!parsed || !isShareTime(parsed.timestamp)) {
          return res.redirect('/');
        }
        const card = await this.findShareCard(parsed);
        if (!card) return res.redirect('/');
        const pageUrl = `${PUBLIC_URL}/api/s/${req.params.id}`;
        // No ".png": nginx serves any *.png path as a static file
        res.type('html').send(share.buildPage(card, { pageUrl, imageUrl: `${pageUrl}/image` }));
      } catch (error) {
        console.error('✗ Share page error:', error.message);
        res.redirect('/');
      }
    }));

    this.router.get('/s/:id/image', preview(async (req, res) => {
      const { id } = req.params;
      const parsed = share.parseId(id);
      if (!parsed || !isShareTime(parsed.timestamp)) return res.status(404).end();
      try {
        let image = this.shareImages.get(id);
        if (!image) {
          image = this.findShareCard(parsed).then(card => card ? share.renderPng(share.buildSvg(card)) : null);
          this.shareImages.set(id, image);
          if (this.shareImages.size > 40) this.shareImages.delete(this.shareImages.keys().next().value);
        }
        const png = await image;
        if (!png) {
          if (this.shareImages.get(id) === image) this.shareImages.delete(id);
          return res.status(404).end();
        }
        const ttl = Math.min(86400, Math.max(0, Math.floor((parsed.timestamp + share.MAX_AGE_MS - Date.now()) / 1000)));
        res.setHeader('Cache-Control', `public, max-age=${ttl}`);
        res.type('png').send(png);
      } catch (error) {
        this.shareImages.delete(id);
        console.error('✗ Share image error:', error.message);
        res.status(503).end();
      }
    }));
  }

  setupRoutes() {
    this.setupShareRoutes();

    // Version endpoint reads frontend/version.json.
    this.router.get('/version', (req, res) => {
      res.set('Cache-Control', 'no-store');
      // Old workers cache this endpoint explicitly, including responses marked no-store.
      res.vary('Accept');
      // Old PWA bundles delete all caches on a version mismatch. Let their worker update instead.
      const accept = req.get('Accept');
      if (!accept || accept.trim() === '*/*') {
        return res.status(204).end();
      }
      res.json({
        version: appVersion,
        timestamp: new Date().toISOString(),
        serviceWorkerVersion: `jollykite-v${appVersion}`
      });
    });

    // Server-Sent Events endpoint for real-time updates
    this.router.get('/wind/stream', async (req, res) => {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Access-Control-Allow-Origin', '*');

      res.flushHeaders();

      // Подписка до чтения БД: не теряем обновление, пришедшее во время загрузки.
      // Add client to broadcast list
      this.sseClients.push(res);
      console.log(`📡 SSE client connected (total: ${this.sseClients.length})`);

      // Keep-alive heartbeat (send comment every 30 seconds to keep connection alive)
      const heartbeatInterval = setInterval(() => {
        try {
          res.write(': heartbeat\n\n');
        } catch (error) {
          clearInterval(heartbeatInterval);
        }
      }, 30000); // 30 seconds

      // Remove client on disconnect
      req.on('close', () => {
        clearInterval(heartbeatInterval);
        this.sseClients = this.sseClients.filter(client => client !== res);
        console.log(`📡 SSE client disconnected (total: ${this.sseClients.length})`);
      });

      try {
        const currentData = await this.dbManager.getLatestData();
        const trend = await this.dbManager.calculateTrend();
        if (currentData && !res.destroyed) {
          const message = JSON.stringify({
            type: 'wind_update', data: this.formatWindData(currentData),
            trend, timestamp: new Date().toISOString()
          });
          res.write(`data: ${message}\n\n`);
        }
      } catch (error) {
        console.error('✗ Ошибка загрузки начальных данных SSE:', error.message);
        res.end();
      }
    });

    // Get current wind data
    this.router.get('/wind/current', async (req, res) => {
      try {
        const data = await this.dbManager.getLatestData();
        res.setHeader('Cache-Control', 'no-store');
        if (!data) {
          res.status(404).json({ error: 'No wind data available' });
        } else {
          res.json(this.formatWindData(data));
        }
        // Ответ из БД уже отправлен; сеть источника не задерживает пользователя.
        this.windCollector.refreshPrimaryIfStale(data).catch(error => {
          console.error('✗ Ошибка фонового обновления ветра:', error.message);
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind history for last 7 days (grouped by day, 6:00-19:00 only)
    // IMPORTANT: This must be before the generic /wind/history/:hours? route
    this.router.get('/wind/history/week', async (req, res) => {
      try {
        const days = parseInt(req.query.days) || 7;
        const data = await this.dbManager.getDataByHours(days * 24);

        // Group data by day
        const groupedByDay = {};

        data.forEach(record => {
          // Get Bangkok time hour for filtering
          const timestamp = new Date(record.timestamp);
          const bangkokHour = parseInt(timestamp.toLocaleString('en-US', {
            timeZone: 'Asia/Bangkok',
            hour: 'numeric',
            hour12: false
          }));

          // Only include data from 6:00 to 19:00 Bangkok time
          if (bangkokHour < 6 || bangkokHour >= 19) {
            return;
          }

          // Get Bangkok date for grouping (en-CA format gives YYYY-MM-DD)
          const dateKey = timestamp.toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });

          if (!groupedByDay[dateKey]) {
            groupedByDay[dateKey] = {
              date: dateKey,
              data: []
            };
          }

          groupedByDay[dateKey].data.push({
            time: record.timestamp,
            avg_speed: parseFloat(record.wind_speed_knots) || 0,
            max_gust: parseFloat(record.wind_gust_knots || record.wind_speed_knots) || 0,
            direction: this.calibrationManager.applyOffset(parseInt(record.wind_direction) || 0)
          });
        });

        // Convert to array and sort by date (newest first)
        const result = Object.values(groupedByDay)
          .sort((a, b) => new Date(b.date) - new Date(a.date))
          .slice(0, days);

        res.json(result);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind history for last N hours
    this.router.get('/wind/history/:hours?', async (req, res) => {
      try {
        const hours = parseInt(req.params.hours) || 24;
        const data = await this.dbManager.getDataByHours(hours);
        res.json(data.map(d => this.formatWindData(d)));
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get today's aggregate for gradient display
    // Supports both hourly (default) and custom interval (e.g., 5-minute) aggregation
    this.router.get('/wind/today/gradient', async (req, res) => {
      try {
        const startHour = parseInt(req.query.start) || 6;
        const endHour = parseInt(req.query.end) || 20;
        const interval = parseInt(req.query.interval);

        let data;
        if (interval && interval > 0) {
          data = await this.dbManager.getIntervalAggregateToday(startHour, endHour, interval);
        } else {
          data = await this.dbManager.getHourlyAggregateToday(startHour, endHour);
        }

        // Apply calibration offset to direction data
        data.forEach(d => {
          if (d.avg_direction !== undefined) {
            d.avg_direction = this.calibrationManager.applyOffset(d.avg_direction);
          }
        });

        res.json(data);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind statistics
    this.router.get('/wind/statistics/:hours?', async (req, res) => {
      try {
        const hours = parseInt(req.params.hours) || 24;
        const stats = await this.dbManager.getStatistics(hours);
        if (stats && stats.avg_direction !== undefined) {
          stats.avg_direction = this.calibrationManager.applyOffset(stats.avg_direction);
        }
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind trend (increasing/decreasing/stable)
    this.router.get('/wind/trend', async (req, res) => {
      try {
        const trend = await this.dbManager.calculateTrend();
        res.json(trend);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get list of forecast models with accuracy metrics
    this.router.get('/wind/forecast/models', async (req, res) => {
      try {
        if (!this.forecastModelManager) {
          return res.status(503).json({ error: 'Forecast model service not available' });
        }

        const metrics = await this.forecastModelManager.getModelAccuracyMetrics();
        const bestModel = await this.forecastModelManager.getBestModel();

        const models = this.forecastModelManager.models.map(m => {
          const accuracy = metrics.find(a => a.model_id === m.id);
          return {
            id: m.id,
            name: m.name,
            isBest: m.id === bestModel,
            accuracy: accuracy ? {
              rmseSpeed: accuracy.rmse_speed ? parseFloat(parseFloat(accuracy.rmse_speed).toFixed(2)) : null,
              maeSpeed: accuracy.mae_speed ? parseFloat(parseFloat(accuracy.mae_speed).toFixed(2)) : null,
              rmseDirection: accuracy.rmse_direction ? parseFloat(parseFloat(accuracy.rmse_direction).toFixed(1)) : null,
              maeDirection: accuracy.mae_direction ? parseFloat(parseFloat(accuracy.mae_direction).toFixed(1)) : null,
              correlationSpeed: accuracy.correlation_speed ? parseFloat(parseFloat(accuracy.correlation_speed).toFixed(3)) : null,
              correctionFactor: accuracy.correction_factor ? parseFloat(parseFloat(accuracy.correction_factor).toFixed(3)) : null,
              evaluationCount: accuracy.eval_count || 0,
              score: accuracy.score ? parseFloat(parseFloat(accuracy.score).toFixed(4)) : null
            } : null
          };
        });

        res.json({ models, bestModel, evaluationPeriodDays: 14 });
      } catch (error) {
        console.error('Forecast models API error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Compare all forecast models side-by-side
    this.router.get('/wind/forecast/compare', async (req, res) => {
      try {
        if (!this.forecastModelManager) {
          return res.status(503).json({ error: 'Forecast model service not available' });
        }

        const forecasts = await this.forecastModelManager.fetchAllModelForecasts();
        forecasts.bestModel = await this.forecastModelManager.getBestModel();
        res.json(forecasts);
      } catch (error) {
        console.error('Forecast compare API error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Debug: Force save forecast snapshots
    this.router.post('/wind/forecast/snapshot', async (req, res) => {
      try {
        if (!this.forecastModelManager) {
          return res.status(503).json({ error: 'Forecast model service not available' });
        }
        const count = await this.forecastModelManager.saveForcastSnapshots();
        res.json({ success: true, modelsSaved: count });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Debug: Force accuracy evaluation
    this.router.post('/wind/forecast/evaluate', async (req, res) => {
      try {
        if (!this.forecastModelManager) {
          return res.status(503).json({ error: 'Forecast model service not available' });
        }
        await this.forecastModelManager.evaluateAccuracy();
        const metrics = await this.forecastModelManager.getModelAccuracyMetrics();
        res.json({ success: true, metrics });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind forecast from Open-Meteo (supports ?model= query param)
    this.router.get('/wind/forecast', async (req, res) => {
      try {
        if (!this.forecastCollector) {
          return res.status(503).json({ error: 'Forecast service not available' });
        }

        let modelId = req.query.model;
        let baseUrl = null;

        if (this.forecastModelManager) {
          modelId = modelId || await this.forecastModelManager.getBestModel();
          const modelDef = this.forecastModelManager.models.find(m => m.id === modelId);
          if (modelDef) {
            baseUrl = modelDef.baseUrl;
          }
        }

        const days = req.query.days ? parseInt(req.query.days, 10) : 3;
        const forecast = await this.forecastCollector.fetchWindForecast(baseUrl, days);

        // Apply model-specific correction and tag entries
        if (this.forecastModelManager && modelId) {
          const correctionFactor = await this.forecastModelManager.getCorrectionFactor(modelId);
          const corrected = this.forecastCollector.applyCorrection(forecast, correctionFactor);
          corrected.forEach(entry => { entry.model = modelId; });
          return res.json(corrected);
        }

        res.json(forecast);
      } catch (error) {
        console.error('Forecast API error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get combined history + extrapolated forecast for today's full timeline
    this.router.get('/wind/today/full', async (req, res) => {
      try {
        const startHour = parseInt(req.query.start) || 6;
        const endHour = parseInt(req.query.end) || 19;
        const interval = parseInt(req.query.interval) || 5;

        // Get today's actual wind data (history)
        const historyData = await this.dbManager.getIntervalAggregateToday(startHour, endHour, interval);

        // Apply calibration offset to direction data
        if (historyData) {
          historyData.forEach(d => {
            if (d.avg_direction !== undefined) {
              d.avg_direction = this.calibrationManager.applyOffset(d.avg_direction);
            }
          });
        }

        if (!historyData || historyData.length === 0) {
          return res.json({
            history: [],
            forecast: [],
            correctionFactor: 1.0,
            currentTime: null
          });
        }

        // Get current time in Bangkok timezone
        const now = new Date();
        const bangkokTime = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Bangkok' }));
        const currentHour = bangkokTime.getHours();
        const currentMinute = bangkokTime.getMinutes();

        // Get forecast for today
        if (!this.forecastCollector) {
          return res.json({
            history: historyData,
            forecast: [],
            correctionFactor: 1.0,
            currentTime: { hour: currentHour, minute: currentMinute }
          });
        }

        // Use best model if forecast model manager is available
        const bestModelId = this.forecastModelManager ? await this.forecastModelManager.getBestModel() : null;
        const bestModelDef = bestModelId && this.forecastModelManager
          ? this.forecastModelManager.models.find(m => m.id === bestModelId)
          : null;
        const fullForecast = await this.forecastCollector.fetchWindForecast(bestModelDef?.baseUrl || null);

        // Filter forecast for today only
        const todayForecast = fullForecast.filter(f => {
          const forecastDate = new Date(f.date);
          return forecastDate.toDateString() === bangkokTime.toDateString();
        });

        // Convert history data to format compatible with correction factor calculation
        const historyForComparison = historyData.map(h => ({
          time: `${bangkokTime.toDateString()} ${h.hour}:${h.minute || 0}:00`,
          avg_speed: h.avg_speed
        }));

        // Calculate correction factor based on history vs forecast comparison
        const correctionFactor = this.forecastCollector.calculateCorrectionFactor(
          historyForComparison,
          todayForecast
        );

        // Filter forecast to only include future hours
        const futureForecast = todayForecast.filter(f => {
          const forecastDate = new Date(f.date);
          const forecastHour = forecastDate.getHours();
          return forecastHour > currentHour ||
                 (forecastHour === currentHour && forecastDate.getMinutes() > currentMinute);
        });

        // Apply correction factor to future forecast
        const correctedForecast = this.forecastCollector.applyCorrection(futureForecast, correctionFactor);

        const response = {
          history: historyData,
          forecast: correctedForecast,
          correctionFactor: parseFloat(correctionFactor.toFixed(2)),
          currentTime: { hour: currentHour, minute: currentMinute }
        };
        if (bestModelId) {
          response.model = bestModelId;
        }
        res.json(response);
      } catch (error) {
        console.error('Error generating full timeline:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get current calibration offset and live direction preview
    this.router.get('/calibration', async (req, res) => {
      try {
        const offset = this.calibrationManager.getOffset();
        const latest = await this.dbManager.getLatestData();
        const rawDir = latest ? parseInt(latest.wind_direction || 0) : null;
        const rawDirAvg = latest && latest.wind_direction_avg ? parseInt(latest.wind_direction_avg) : null;

        res.json({
          offset,
          rawDirection: rawDir,
          correctedDirection: rawDir !== null ? this.calibrationManager.applyOffset(rawDir) : null,
          rawDirectionAvg: rawDirAvg,
          correctedDirectionAvg: rawDirAvg !== null ? this.calibrationManager.applyOffset(rawDirAvg) : null,
          windSpeed: latest ? parseFloat(parseFloat(latest.wind_speed_knots).toFixed(1) || 0) : null,
          timestamp: latest ? latest.timestamp : null
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Set calibration offset
    this.router.post('/calibration', (req, res) => {
      try {
        const { offset } = req.body;
        if (offset === undefined || offset === null) {
          return res.status(400).json({ error: 'offset is required' });
        }

        const success = this.calibrationManager.setOffset(offset);
        if (!success) {
          return res.status(400).json({ error: 'Invalid offset value (must be integer -180 to +180)' });
        }

        console.log(`🧭 Wind direction calibration offset set to: ${offset}°`);
        res.json({ success: true, offset: this.calibrationManager.getOffset() });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Debug: Get database statistics
    this.router.get('/debug/db-stats', async (req, res) => {
      try {
        const stats = await this.dbManager.getStatistics(24);
        const totalCount = await this.dbManager.getTotalCount();
        const recentTimestamps = await this.dbManager.getRecentTimestamps(12);

        res.json({
          totalRecords: totalCount,
          statistics: stats,
          recent12Timestamps: recentTimestamps
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get archived data for last N days
    this.router.get('/archive/days/:days?', async (req, res) => {
      try {
        const days = parseInt(req.params.days) || 30;
        const data = await this.archiveManager.getArchivedDataByDays(days);
        res.json(data);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get archived data for specific day (for history gradient)
    this.router.get('/archive/day/:date', async (req, res) => {
      try {
        const date = req.params.date; // Format: YYYY-MM-DD
        const startHour = parseInt(req.query.start) || 6;
        const endHour = parseInt(req.query.end) || 19;
        const data = await this.archiveManager.getArchivedDataForDay(date, startHour, endHour);
        res.json(data);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get archive statistics
    this.router.get('/archive/statistics/:days?', async (req, res) => {
      try {
        const days = parseInt(req.params.days) || 30;
        const stats = await this.archiveManager.getArchiveStatistics(days);
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get monthly "rideable days" statistics for the selected sport,
    // personalized for the rider's weight + available kite quiver.
    //
    // A day counts as rideable if during 6:00–19:00 Bangkok time there were
    // ≥ minHours hours where wind speed falls into a range where at least
    // one kite size in the sport's quiver is within ±35% of the optimal
    // size for the rider's weight (mirrors the "acceptable" tolerance from
    // the frontend KiteSizeCalculator.getSuitability).
    //
    // Wind direction is not considered — station calibration is unreliable
    // for some sensors, so offshore filtering would distort historical
    // aggregates more than it helps.
    //
    // Query params:
    //   months   - how many past months to return (default 12, max 24)
    //   sport    - twintip | hydrofoil | wingfoil (default twintip)
    //   weight   - rider weight in kg (default 75, clamped to 40..120)
    //   minHours - min hours of suitable wind required (default 2)
    this.router.get('/archive/monthly-rideable', async (req, res) => {
      try {
        const sport = (req.query.sport || 'twintip').toString();

        // Mirrors frontend config.kiteSize.calculation
        const sportConfig = {
          twintip:   { factor: 35, sizes: [8, 9, 10, 11, 12, 13.5, 14, 17],     minWind: 8,  maxWind: 35 },
          hydrofoil: { factor: 25, sizes: [8, 9, 10, 11, 12, 13.5, 14, 17],     minWind: 6,  maxWind: 30 },
          wingfoil:  { factor: 22, sizes: [3, 3.5, 4, 4.5, 5, 5.5, 6, 7],       minWind: 10, maxWind: 35 }
        };
        const cfg = sportConfig[sport] || sportConfig.twintip;
        const TOLERANCE = 0.35; // matches KiteSizeCalculator's "acceptable" band

        const months = Math.min(Math.max(parseInt(req.query.months) || 12, 1), 60);
        const minHours = Math.max(parseInt(req.query.minHours) || 2, 1);

        const rawWeight = parseFloat(req.query.weight);
        const weight = isFinite(rawWeight)
          ? Math.min(Math.max(rawWeight, 40), 120)
          : 75;

        // Effective wind range for this rider:
        //   smallest kite covers the high-wind end, largest kite covers the low-wind end.
        // Acceptability: |kite - optimal| / optimal ≤ TOLERANCE
        // optimal = weight * factor / wind²
        const sMin = Math.min(...cfg.sizes);
        const sMax = Math.max(...cfg.sizes);

        // Lowest wind where the largest kite is still within tolerance:
        //   s_max ≥ (1 - TOL) * optimal  →  wind ≥ sqrt((1-TOL) * weight * factor / s_max)
        const minWindRider = Math.sqrt((1 - TOLERANCE) * weight * cfg.factor / sMax);
        // Highest wind where the smallest kite is still within tolerance:
        //   s_min ≤ (1 + TOL) * optimal  →  wind ≤ sqrt((1+TOL) * weight * factor / s_min)
        const maxWindRider = Math.sqrt((1 + TOLERANCE) * weight * cfg.factor / sMin);

        // Clamp to the absolute sport bounds (below sport.minWind it's pointless,
        // above sport.maxWind it's not safe)
        const minWind = Math.max(minWindRider, cfg.minWind);
        const maxWind = Math.min(maxWindRider, cfg.maxWind);

        const stats = await this.archiveManager.getMonthlyRideableStats({
          months,
          minWind,
          maxWind,
          minHours
        });

        res.json({
          sport,
          weight,
          minWind: parseFloat(minWind.toFixed(1)),
          maxWind: parseFloat(maxWind.toFixed(1)),
          minHours,
          months: stats
        });
      } catch (error) {
        console.error('Monthly rideable stats error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Per-day breakdown for one calendar month with rideable flag per hour.
    // Used by the frontend to expand a month row into daily mini-charts.
    //
    // Query params:
    //   month    - 'YYYY-MM' (Bangkok calendar)
    //   sport    - twintip | hydrofoil | wingfoil (default twintip)
    //   weight   - rider weight in kg (default 75)
    //   stationId - default 'pak_nam_pran'
    this.router.get('/archive/month-days', async (req, res) => {
      try {
        const month = (req.query.month || '').toString();
        if (!/^\d{4}-\d{2}$/.test(month)) {
          return res.status(400).json({ error: 'month=YYYY-MM is required' });
        }

        const sport = (req.query.sport || 'twintip').toString();
        const stationId = (req.query.stationId || 'pak_nam_pran').toString();

        const sportConfig = {
          twintip:   { factor: 35, sizes: [8, 9, 10, 11, 12, 13.5, 14, 17], minWind: 8,  maxWind: 35 },
          hydrofoil: { factor: 25, sizes: [8, 9, 10, 11, 12, 13.5, 14, 17], minWind: 6,  maxWind: 30 },
          wingfoil:  { factor: 22, sizes: [3, 3.5, 4, 4.5, 5, 5.5, 6, 7],   minWind: 10, maxWind: 35 }
        };
        const cfg = sportConfig[sport] || sportConfig.twintip;
        const TOLERANCE = 0.35;

        const rawWeight = parseFloat(req.query.weight);
        const weight = isFinite(rawWeight) ? Math.min(Math.max(rawWeight, 40), 120) : 75;

        const sMin = Math.min(...cfg.sizes);
        const sMax = Math.max(...cfg.sizes);
        const minWindRider = Math.sqrt((1 - TOLERANCE) * weight * cfg.factor / sMax);
        const maxWindRider = Math.sqrt((1 + TOLERANCE) * weight * cfg.factor / sMin);
        const minWind = Math.max(minWindRider, cfg.minWind);
        const maxWind = Math.min(maxWindRider, cfg.maxWind);

        const rows = await this.archiveManager.getHourlyRowsForMonth(month, stationId);

        const bkkDate = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Bangkok', year: 'numeric', month: '2-digit', day: '2-digit'
        });
        const bkkHour = new Intl.DateTimeFormat('en-US', {
          timeZone: 'Asia/Bangkok', hour: 'numeric', hour12: false
        });

        const days = new Map();
        for (const row of rows) {
          const ts = new Date(row.hour_timestamp);
          const date = bkkDate.format(ts);
          const hour = parseInt(bkkHour.format(ts), 10);
          const speed = parseFloat(row.avg_wind_speed);
          const speedNum = isFinite(speed) ? +speed.toFixed(1) : null;
          const maxSpeed = row.max_wind_speed !== null ? +parseFloat(row.max_wind_speed).toFixed(1) : null;
          const gust = row.max_wind_gust !== null ? +parseFloat(row.max_wind_gust).toFixed(1) : null;
          const dir = row.dominant_wind_direction !== null ? parseInt(row.dominant_wind_direction, 10) : null;
          const rideable = speedNum !== null && speedNum >= minWind && speedNum <= maxWind;

          if (!days.has(date)) days.set(date, []);
          days.get(date).push({ hour, avgWind: speedNum, maxWind: maxSpeed, maxGust: gust, dir, rideable });
        }

        const result = [];
        for (const [date, hours] of Array.from(days.entries()).sort((a, b) => a[0].localeCompare(b[0]))) {
          hours.sort((a, b) => a.hour - b.hour);
          const rideableHours = hours.filter(h => h.rideable).length;
          result.push({ date, rideableHours, hours });
        }

        res.json({
          month,
          sport,
          weight,
          minWind: +minWind.toFixed(1),
          maxWind: +maxWind.toFixed(1),
          days: result
        });
      } catch (error) {
        console.error('Daily breakdown error:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind patterns by hour of day
    this.router.get('/archive/patterns/:days?', async (req, res) => {
      try {
        const days = parseInt(req.params.days) || 30;
        const patterns = await this.archiveManager.getWindPatternByHour(days);
        res.json(patterns);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Force data collection (for testing)
    this.router.post('/wind/collect', async (req, res) => {
      try {
        await this.windCollector.collectWindData();
        const data = await this.dbManager.getLatestData();
        res.json({ success: true, data: this.formatWindData(data) });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Historical import — pulls 5-min measurements from the public Ambient
    // Weather endpoint and writes them with dedupe.
    // Body / query: { from?: ISO|epochMs, to?: ISO|epochMs, days?: number, stationIds?: string[] }
    // Defaults: full year history for all ambient stations.
    this.router.post('/wind/import', async (req, res) => {
      if (!this.historyImporter) {
        return res.status(503).json({ error: 'History importer is not configured' });
      }
      try {
        const params = { ...req.query, ...req.body };
        const now = Date.now();

        const parseTime = (v) => {
          if (v === undefined || v === null || v === '') return null;
          if (typeof v === 'number') return v;
          if (/^\d+$/.test(String(v))) return parseInt(v, 10);
          const t = Date.parse(v);
          return Number.isNaN(t) ? null : t;
        };

        let fromMs = parseTime(params.from);
        let toMs = parseTime(params.to);
        const days = params.days ? parseInt(params.days, 10) : null;

        if (toMs === null) toMs = now;
        if (fromMs === null) {
          const span = days && days > 0 ? days : 365;
          fromMs = toMs - span * 24 * 60 * 60 * 1000;
        }
        if (fromMs >= toMs) {
          return res.status(400).json({ error: 'from must be earlier than to' });
        }

        let stationIds = params.stationIds || params.stationId;
        if (typeof stationIds === 'string') {
          stationIds = stationIds.split(',').map(s => s.trim()).filter(Boolean);
        }

        const results = await this.historyImporter.importAll(fromMs, toMs, stationIds);
        res.json({
          success: true,
          from: new Date(fromMs).toISOString(),
          to: new Date(toMs).toISOString(),
          results
        });
      } catch (error) {
        console.error('Import failed:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Backtest forecast models vs hourly_archive using historical-forecast-api.
    // Body/query: { from?, to?, days?, modelIds? }. Defaults: last 730 days, all models.
    this.router.post('/wind/forecast/backtest', async (req, res) => {
      if (!this.backtestImporter) {
        return res.status(503).json({ error: 'Backtest importer is not configured' });
      }
      try {
        const params = { ...req.query, ...req.body };
        const now = Date.now();
        const parseTime = (v) => {
          if (v === undefined || v === null || v === '') return null;
          if (typeof v === 'number') return v;
          if (/^\d+$/.test(String(v))) return parseInt(v, 10);
          const t = Date.parse(v);
          return Number.isNaN(t) ? null : t;
        };
        let fromMs = parseTime(params.from);
        let toMs = parseTime(params.to);
        const days = params.days ? parseInt(params.days, 10) : null;
        if (toMs === null) toMs = now;
        if (fromMs === null) {
          const span = days && days > 0 ? days : 730;
          fromMs = toMs - span * 24 * 60 * 60 * 1000;
        }
        if (fromMs >= toMs) {
          return res.status(400).json({ error: 'from must be earlier than to' });
        }
        let modelIds = params.modelIds || params.modelId;
        if (typeof modelIds === 'string') {
          modelIds = modelIds.split(',').map(s => s.trim()).filter(Boolean);
        }
        const results = await this.backtestImporter.importAll(fromMs, toMs, modelIds);
        res.json({
          success: true,
          from: new Date(fromMs).toISOString(),
          to: new Date(toMs).toISOString(),
          results
        });
      } catch (error) {
        console.error('Backtest failed:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Per-model aggregate accuracy from backtest data.
    this.router.get('/wind/forecast/backtest/summary', async (req, res) => {
      if (!this.backtestImporter) {
        return res.status(503).json({ error: 'Backtest importer is not configured' });
      }
      try {
        const summary = await this.backtestImporter.getSummary();
        // Decorate with model display names if available
        const modelMap = new Map((this.forecastModelManager?.models || []).map(m => [m.id, m.name]));
        const decorated = summary.map(row => ({
          ...row,
          name: modelMap.get(row.model_id) || row.model_id
        }));
        res.json({ models: decorated });
      } catch (error) {
        console.error('Backtest summary failed:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Per-model monthly bias / MAE for seasonal drift insight.
    this.router.get('/wind/forecast/backtest/by-month', async (req, res) => {
      if (!this.backtestImporter) {
        return res.status(503).json({ error: 'Backtest importer is not configured' });
      }
      try {
        const rows = await this.backtestImporter.getByMonth();
        res.json({ rows });
      } catch (error) {
        console.error('Backtest by-month failed:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Refresh the last 24 hours for all ambient stations (gap fill).
    this.router.post('/wind/import/daily', async (req, res) => {
      if (!this.historyImporter) {
        return res.status(503).json({ error: 'History importer is not configured' });
      }
      try {
        let stationIds = req.body?.stationIds || req.query?.stationIds;
        if (typeof stationIds === 'string') {
          stationIds = stationIds.split(',').map(s => s.trim()).filter(Boolean);
        }
        const results = await this.historyImporter.importLastDay(stationIds);
        res.json({ success: true, results });
      } catch (error) {
        console.error('Daily import failed:', error);
        res.status(500).json({ error: error.message });
      }
    });

    // Force hourly archiving (for testing)
    this.router.post('/archive/hourly', async (req, res) => {
      try {
        const data = await this.windCollector.archiveHourlyData();
        if (!data) {
          return res.json({ success: false, message: 'No data to archive' });
        }
        res.json({ success: true, data });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Subscribe to push notifications
    this.router.post('/notifications/subscribe', (req, res) => {
      try {
        const subscription = req.body;
        const { endpoint, keys } = subscription ?? {};
        if (typeof endpoint !== 'string' || !endpoint
          || typeof keys?.auth !== 'string' || !keys.auth || typeof keys?.p256dh !== 'string' || !keys.p256dh) {
          return res.status(400).json({ error: 'Invalid subscription' });
        }

        const added = this.notificationManager.addSubscription(subscription);
        if (!added && !this.notificationManager.hasSubscription(subscription)) {
          return res.status(409).json({ error: 'Subscription keys do not match' });
        }
        res.json({ success: true, added });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    this.router.post('/notifications/status', (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      res.json({ subscribed: this.notificationManager.hasSubscription(req.body) });
    });

    // Unsubscribe from push notifications
    this.router.post('/notifications/unsubscribe', (req, res) => {
      try {
        const { endpoint } = req.body;
        if (!endpoint) {
          return res.status(400).json({ error: 'Endpoint required' });
        }

        const removed = this.notificationManager.removeSubscription(endpoint);
        res.json({ success: true, removed });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get notification statistics
    this.router.get('/notifications/stats', (req, res) => {
      try {
        const stats = this.notificationManager.getStats();
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Test push notification (for debugging)
    this.router.post('/notifications/test', async (req, res) => {
      try {
        const subscriptions = this.notificationManager.subscriptions;
        if (subscriptions.length === 0) {
          return res.status(400).json({ error: 'No subscriptions found' });
        }

        const payload = JSON.stringify({
          title: 'Test Notification',
          body: 'Push notifications are working correctly!',
          icon: '/icons/icon-192x192.png',
          badge: '/icons/icon-72x72.png',
          url: '/',
          timestamp: new Date().toISOString()
        });

        let sentCount = 0;
        let errors = [];

        // Use webpush from NotificationManager (already configured with VAPID keys)
        const webpush = (await import('web-push')).default;

        for (const subscription of subscriptions) {
          try {
            await webpush.sendNotification(subscription, payload);
            sentCount++;
            console.log(`Test notification sent to: ${subscription.endpoint.substring(0, 50)}...`);
          } catch (error) {
            errors.push({
              endpoint: subscription.endpoint.substring(0, 50),
              error: error.message,
              statusCode: error.statusCode
            });
          }
        }

        res.json({
          success: true,
          sent: sentCount,
          total: subscriptions.length,
          errors: errors.length > 0 ? errors : undefined
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Register APNs device token (iOS)
    this.router.post('/notifications/apns/register', (req, res) => {
      try {
        const { deviceToken } = req.body;
        if (!deviceToken || typeof deviceToken !== 'string' || deviceToken.length < 32) {
          return res.status(400).json({ error: 'Valid deviceToken required' });
        }

        const added = this.notificationManager.apns.addDevice(deviceToken);
        res.json({ success: true, added });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Unregister APNs device token (iOS)
    this.router.post('/notifications/apns/unregister', (req, res) => {
      try {
        const { deviceToken } = req.body;
        if (!deviceToken) {
          return res.status(400).json({ error: 'deviceToken required' });
        }

        const removed = this.notificationManager.apns.removeDevice(deviceToken);
        res.json({ success: true, removed });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // === Station endpoints ===

    // Get list of all stations (metadata)
    this.router.get('/stations', (req, res) => {
      try {
        res.json(this.stations.map(s => ({
          id: s.id,
          name: s.name,
          lat: s.lat,
          lon: s.lon,
          elevation: s.elevation,
          isPrimary: s.isPrimary,
          type: s.type
        })));
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get current wind data from all stations
    this.router.get('/stations/current', async (req, res) => {
      try {
        const allLatest = await this.dbManager.getLatestDataAllStations();
        const result = {};

        for (const station of this.stations) {
          const data = allLatest.find(d => d.station_id === station.id);
          result[station.id] = {
            station: {
              id: station.id,
              name: station.name,
              lat: station.lat,
              lon: station.lon,
              isPrimary: station.isPrimary
            },
            wind: data ? this.formatWindData(data) : null
          };
        }

        res.json(result);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get current wind data for a specific station
    this.router.get('/stations/:id/current', async (req, res) => {
      try {
        const stationId = req.params.id;
        const station = this.stations.find(s => s.id === stationId);
        if (!station) {
          return res.status(404).json({ error: `Station '${stationId}' not found` });
        }

        const data = await this.dbManager.getLatestData(stationId);
        if (!data) {
          return res.status(404).json({ error: 'No wind data available for this station' });
        }
        res.json(this.formatWindData(data));
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind history for a specific station
    this.router.get('/stations/:id/history/:hours?', async (req, res) => {
      try {
        const stationId = req.params.id;
        const station = this.stations.find(s => s.id === stationId);
        if (!station) {
          return res.status(404).json({ error: `Station '${stationId}' not found` });
        }

        const hours = parseInt(req.params.hours) || 24;
        const data = await this.dbManager.getDataByHours(hours, stationId);
        res.json(data.map(d => this.formatWindData(d)));
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Get wind statistics for a specific station
    this.router.get('/stations/:id/statistics/:hours?', async (req, res) => {
      try {
        const stationId = req.params.id;
        const station = this.stations.find(s => s.id === stationId);
        if (!station) {
          return res.status(404).json({ error: `Station '${stationId}' not found` });
        }

        const hours = parseInt(req.params.hours) || 24;
        const stats = await this.dbManager.getStatistics(hours, stationId);
        if (stats && stats.avg_direction !== undefined) {
          stats.avg_direction = this.calibrationManager.applyOffset(stats.avg_direction);
        }
        res.json(stats);
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });

    // Debug: Check wind stability conditions
    this.router.get('/notifications/check-conditions', async (req, res) => {
      try {
        const recentMeasurements = await this.dbManager.getLastMeasurements(3);

        if (!recentMeasurements || recentMeasurements.length < 3) {
          return res.json({
            canNotify: false,
            reason: 'Insufficient measurements',
            measurementsCount: recentMeasurements?.length || 0,
            requiredCount: 3
          });
        }

        const stability = this.notificationManager.checkWindStability(recentMeasurements);
        const stats = this.notificationManager.getStats();

        res.json({
          canNotify: stability.stable,
          stability: stability,
          measurements: recentMeasurements.map(m => ({
            timestamp: m.timestamp,
            speed: m.wind_speed_knots || m.windSpeedKnots,
            direction: m.wind_direction || m.windDirection,
            gust: m.wind_gust_knots || m.gustKnots
          })),
          stats: stats
        });
      } catch (error) {
        res.status(500).json({ error: error.message });
      }
    });
  }

  /**
   * Format wind data for API response (applies calibration offset to directions)
   */
  formatWindData(data) {
    if (!data) return null;

    const rawDir = parseInt(data.wind_direction || 0);
    const rawDirAvg = data.wind_direction_avg ? parseInt(data.wind_direction_avg) : null;

    return {
      timestamp: data.timestamp,
      windSpeedKnots: parseFloat(parseFloat(data.wind_speed_knots).toFixed(1) || 0),
      windGustKnots: data.wind_gust_knots ? parseFloat(parseFloat(data.wind_gust_knots).toFixed(1)) : null,
      maxGustKnots: data.max_gust_knots ? parseFloat(parseFloat(data.max_gust_knots).toFixed(1)) : null,
      windDir: this.calibrationManager.applyOffset(rawDir),
      windDirAvg: this.calibrationManager.applyOffset(rawDirAvg),
      temperature: data.temperature ? parseFloat(parseFloat(data.temperature).toFixed(1)) : null,
      humidity: data.humidity ? parseFloat(parseFloat(data.humidity).toFixed(1)) : null,
      pressure: data.pressure ? parseFloat(parseFloat(data.pressure).toFixed(2)) : null
    };
  }

  /**
   * Calculate wind safety level based on direction and speed
   */
  calculateSafety(direction, speedKnots) {
    const isOffshore = direction >= 225 && direction <= 315; // SW-NW
    const isOnshore = direction >= 45 && direction <= 135;   // NE-SE

    let level = 'medium';

    if (isOffshore) {
      level = 'danger';
    } else if (speedKnots < 5) {
      level = 'low';
    } else if (speedKnots >= 15 && speedKnots <= 25 && isOnshore) {
      level = 'high';
    } else if (speedKnots >= 12 && speedKnots <= 20) {
      level = 'good';
    } else if (speedKnots > 30) {
      level = 'danger';
    }

    return {
      level,
      isOffshore,
      isOnshore,
      text: this.getSafetyText(level),
      color: this.getSafetyColor(level)
    };
  }

  /**
   * Get safety level text
   */
  getSafetyText(level) {
    const texts = {
      low: 'Слабый ветер',
      medium: 'Умеренно',
      good: 'Хорошие условия',
      high: 'Отличные условия!',
      danger: 'Опасно!'
    };
    return texts[level] || 'Неизвестно';
  }

  /**
   * Get safety level color
   */
  getSafetyColor(level) {
    const colors = {
      low: '#87CEEB',
      medium: '#FFA500',
      good: '#FFD700',
      high: '#00FF00',
      danger: '#FF4500'
    };
    return colors[level] || '#808080';
  }

  getRouter() {
    return this.router;
  }
}
