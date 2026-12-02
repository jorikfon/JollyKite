/**
 * Bottom banner: offers to install the PWA, then to enable wind push alerts.
 * Shown to people who came from a shared link, returned a second time or run the installed app.
 */
const DISMISS_MS = 7 * 24 * 60 * 60 * 1000;

let installEvent = null;
let onInstallAvailable = () => {};
// Fires early, possibly before App.init(), so the listener lives at module level
window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installEvent = event;
    onInstallAvailable();
});

class InstallBanner {
    constructor(i18n, notificationManager) {
        this.i18n = i18n;
        this.notifications = notificationManager;
        this.kind = null;
        this.visits = 1;
        this.dismissedAt = 0;
        this.request = 0;
    }

    init() {
        this.root = document.getElementById('installBanner');
        if (!this.root) return false;
        this.text = document.getElementById('installBannerText');
        this.action = document.getElementById('installBannerAction');
        const close = document.getElementById('installBannerClose');

        this.fromShare = new URLSearchParams(window.location.search).has('s');
        try {
            this.dismissedAt = Number(localStorage.getItem('jk_banner_dismissed')) || 0;
            this.visits = Number(localStorage.getItem('jk_visits')) || 0;
            if (!sessionStorage.getItem('jk_visit')) {
                this.visits++;
                sessionStorage.setItem('jk_visit', '1');
                localStorage.setItem('jk_visits', String(this.visits));
            }
        } catch (error) {
            console.warn('Banner preferences unavailable:', error.message);
        }

        this.action.addEventListener('click', () => this.accept());
        close.addEventListener('click', () => {
            this.dismissedAt = Date.now();
            this.root.hidden = true;
            this.kind = null;
            this.request++;
            try {
                localStorage.setItem('jk_banner_dismissed', String(this.dismissedAt));
            } catch (error) {
                console.warn('Banner preferences unavailable:', error.message);
            }
        });
        onInstallAvailable = () => this.update();
        window.addEventListener('appinstalled', () => { installEvent = null; this.update(); });
        this.i18n.on('localeChange', () => this.update());
        this.update();
        return true;
    }

    async pickKind() {
        if (Date.now() - this.dismissedAt < DISMISS_MS) return null;
        const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
        if (!standalone) {
            if (!this.fromShare && this.visits < 2) return null;
            if (installEvent) return 'install';
            // iOS has no install prompt (and no web push until installed)
            const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
                || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
            if (ios) return 'ios';
        }
        if (!this.notifications.isNotificationSupported() || Notification.permission === 'denied') return null;
        return (await this.notifications.isSubscribed()) ? null : 'push';
    }

    async update() {
        const request = ++this.request;
        const kind = await this.pickKind();
        if (request !== this.request) return;
        this.kind = kind;
        this.root.hidden = !this.kind;
        if (!this.kind) return;
        this.text.textContent = this.i18n.t(`install.${this.kind}Text`);
        this.action.hidden = this.kind === 'ios';
        if (!this.action.hidden) this.action.textContent = this.i18n.t(`install.${this.kind}Button`);
    }

    async accept() {
        if (!this.kind || this.action.disabled) return;
        this.action.disabled = true;
        try {
            if (this.kind === 'install') {
                const event = installEvent;
                installEvent = null; // a prompt event works only once
                await event.prompt();
                if ((await event.userChoice).outcome !== 'accepted') {
                    this.root.hidden = true;
                    return;
                }
            } else if (this.kind === 'push') {
                await this.notifications.subscribe();
            }
        } catch (error) {
            console.warn('Banner action failed:', error.message);
        } finally {
            this.action.disabled = false;
        }
        await this.update();
    }
}

export default InstallBanner;
