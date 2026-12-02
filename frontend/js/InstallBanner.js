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
    }

    init() {
        this.root = document.getElementById('installBanner');
        if (!this.root) return false;
        this.text = document.getElementById('installBannerText');
        this.action = document.getElementById('installBannerAction');
        const close = document.getElementById('installBannerClose');

        this.fromShare = new URLSearchParams(window.location.search).has('s');
        if (!sessionStorage.getItem('jk_visit')) {
            sessionStorage.setItem('jk_visit', '1');
            localStorage.setItem('jk_visits', String(Number(localStorage.getItem('jk_visits')) + 1));
        }

        this.action.addEventListener('click', () => this.accept());
        close.addEventListener('click', () => {
            localStorage.setItem('jk_banner_dismissed', String(Date.now()));
            this.root.hidden = true;
        });
        onInstallAvailable = () => this.update();
        window.addEventListener('appinstalled', () => { installEvent = null; this.update(); });
        this.i18n.on('localeChange', () => this.update());
        this.update();
        return true;
    }

    async pickKind() {
        if (Date.now() - Number(localStorage.getItem('jk_banner_dismissed')) < DISMISS_MS) return null;
        const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
        if (!standalone) {
            if (!this.fromShare && Number(localStorage.getItem('jk_visits')) < 2) return null;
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
        this.kind = await this.pickKind();
        this.root.hidden = !this.kind;
        if (!this.kind) return;
        this.text.textContent = this.i18n.t(`install.${this.kind}Text`);
        this.action.hidden = this.kind === 'ios';
        if (!this.action.hidden) this.action.textContent = this.i18n.t(`install.${this.kind}Button`);
    }

    async accept() {
        try {
            if (this.kind === 'install') {
                const event = installEvent;
                installEvent = null; // a prompt event works only once
                await event.prompt();
                if ((await event.userChoice).outcome !== 'accepted') {
                    this.root.hidden = true;
                    return;
                }
            } else {
                await this.notifications.subscribe();
            }
        } catch (error) {
            console.warn('Banner action failed:', error.message);
        }
        await this.update();
    }
}

export default InstallBanner;
