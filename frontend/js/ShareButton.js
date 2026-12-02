import config from './config.js';

/**
 * "Share the wind" button: Web Share API, clipboard as the fallback.
 * Text and link are fetched ahead: iOS Safari rejects navigator.share() after an await in the click.
 */
class ShareButton {
    constructor(i18n) {
        this.i18n = i18n;
        this.payload = null;
        this.request = 0;
    }

    init() {
        this.button = document.getElementById('shareButton');
        if (!this.button) return false;
        this.button.addEventListener('click', () => this.share());
        this.i18n.on('localeChange', () => {
            // the old text is in the wrong language
            this.payload = null;
            this.button.hidden = true;
            this.refresh();
        });
        return true;
    }

    async refresh() {
        if (!this.button) return;
        const request = ++this.request;
        // The previous reading stays shareable meanwhile: hiding on every refresh would jump the layout
        let payload = null;
        try {
            const response = await fetch(`${config.api.backend}/share?lang=${this.i18n.getLocale()}`);
            const data = await response.json();
            if (data.url) payload = data;
        } catch (error) {
            console.warn('Share data unavailable:', error.message);
        }
        if (request !== this.request) return;
        this.payload = payload;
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
