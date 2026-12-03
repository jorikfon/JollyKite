import config from './config.js';
import UnitConverter from './utils/UnitConverter.js';

/**
 * Trend, direction, wave and the "2 h measured + 4 h forecast" chart of the top block.
 * The server builds the chart: the share card shows the very same one.
 */
class WindOutlook {
    constructor(i18n, settings) {
        this.i18n = i18n;
        this.settings = settings;
        this.data = null;
        this.request = 0;
    }

    init() {
        this.i18n.on('localeChange', () => this.render());
    }

    unit() {
        return this.settings.getSetting('windSpeedUnit') || 'knots';
    }

    async refresh(timestamp) {
        if (!timestamp) return;
        const unit = this.unit();
        const key = `${timestamp.getTime()}-${unit}`;
        if (this.key === key && (this.data || this.pending)) return;
        this.key = key;
        this.pending = true;
        const request = ++this.request;
        this.data = null;
        this.render();
        try {
            const query = new URLSearchParams({ unit, at: timestamp.getTime() });
            const response = await fetch(`${config.api.backend}/wind/summary?${query}`, {
                signal: AbortSignal.timeout(config.intervals.windRequestTimeout)
            });
            if (!response.ok) return;
            const data = await response.json();
            if (request !== this.request || !data.chart || Date.parse(data.timestamp) !== timestamp.getTime()) return;
            this.data = data;
            this.render();
        } catch (error) {
            console.warn('Wind outlook unavailable:', error.message);
        } finally {
            if (request === this.request) this.pending = false;
        }
    }

    render() {
        const change = document.getElementById('windChangeLine');
        const detail = document.getElementById('windDetailLine');
        const trendIcon = document.getElementById('windTrendIcon');
        const chart = document.getElementById('windChart');
        if (!change || !detail || !chart) return;
        if (!this.data) {
            change.textContent = '';
            detail.textContent = '';
            chart.replaceChildren();
            return;
        }
        const { trendChange, direction, wave } = this.data;
        const unit = this.unit();

        const delta = trendChange == null ? null : Math.round(UnitConverter.convert(trendChange, 'knots', unit));
        if (trendIcon) trendIcon.dataset.direction = delta > 0 ? 'up' : delta < 0 ? 'down' : '';
        change.textContent = delta === null ? ''
            : delta === 0 ? this.i18n.t('summary.flat')
            : `${delta > 0 ? '+' : '−'}${this.i18n.t('summary.change', { value: Math.abs(delta), unit: this.i18n.t(unit === 'ms' ? 'units.msShort' : 'units.knotsShort') })}`;

        const waveText = wave == null ? null : this.i18n.t('summary.wave', {
            value: wave.toLocaleString(this.i18n.getFullLocale(), { minimumFractionDigits: 1, maximumFractionDigits: 1 })
        });
        const line = [direction && this.i18n.t(`summary.${direction}`), waveText].filter(Boolean).join(' · ');
        detail.textContent = line.charAt(0).toUpperCase() + line.slice(1);

        chart.innerHTML = this.data.chart;
    }
}

export default WindOutlook;
