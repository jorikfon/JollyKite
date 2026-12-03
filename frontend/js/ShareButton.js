import config from './config.js';

/**
 * "Share the wind" button: Web Share API, clipboard as the fallback.
 * Text and link are fetched ahead: iOS Safari rejects navigator.share() after an await in the click.
 */
class ShareButton {
    constructor(i18n, settings) {
        this.i18n = i18n;
        this.settings = settings;
        this.payload = null;
        this.request = 0;
    }

    init() {
        this.button = document.getElementById('shareButton');
        if (!this.button) return false;
        this.button.addEventListener('click', () => this.share());
        this.i18n.on('localeChange', () => {
            this.refresh();
        });
        return true;
    }

    async refresh(timestamp = this.timestamp, direction = this.direction) {
        if (!this.button || !timestamp) return;
        const locale = this.i18n.getLocale();
        const unit = this.settings.getSetting('windSpeedUnit') || 'knots';
        const key = `${timestamp.getTime()}-${direction}-${locale}-${unit}`;
        if (this.key === key && (this.payload || this.pending)) return;
        this.key = key;
        this.timestamp = timestamp;
        this.direction = direction;
        this.pending = true;
        const request = ++this.request;
        this.payload = null;
        this.button.disabled = true;
        let payload = null;
        try {
            const query = new URLSearchParams({ lang: locale, at: timestamp.getTime(), dir: direction, unit });
            const response = await fetch(`${config.api.backend}/share?${query}`, {
                method: 'POST', signal: AbortSignal.timeout(config.intervals.windRequestTimeout)
            });
            if (response.ok) payload = await response.json();
        } catch (error) {
            console.warn('Share data unavailable:', error.message);
        }
        if (request !== this.request) return;
        this.pending = false;
        this.payload = payload;
        this.button.disabled = !payload;
        this.button.hidden = !payload;
    }

    async share() {
        if (!this.payload) return;
        const { title, text, url } = this.payload;
        if (navigator.share) {
            try {
                await navigator.share({ title, text, url });
                return;
            } catch (error) {
                if (error.name === 'AbortError') return; // user closed the sheet
            }
        }
        try {
            await navigator.clipboard.writeText(`${text}\n${url}`);
            this.button.textContent = this.i18n.t('share.copied');
            setTimeout(() => { this.button.textContent = this.i18n.t('share.button'); }, 2000);
        } catch {
            window.prompt(text, url);
        }
    }
}

export default ShareButton;
