import App from './App.js';

// Global app instance
let jollyKiteApp;

// Initialize the app when DOM is ready
document.addEventListener('DOMContentLoaded', async function() {
    // Version is only logged: don't make init wait a round trip for it
    fetch('/version.json')
        .then(r => r.json())
        .then(v => console.log(`Initializing JollyKite App v${v.version}...`))
        .catch(() => {});

    try {
        jollyKiteApp = new App();
        const success = await jollyKiteApp.init();

        if (success) {
            console.log('JollyKite App initialized successfully!');

            // Make app available globally for debugging
            window.jollyKiteApp = jollyKiteApp;
        } else {
            console.error('Failed to initialize JollyKite App');
            showError('Не удалось загрузить приложение. Пожалуйста, обновите страницу.');
        }
    } catch (error) {
        console.error('Error initializing app:', error);
        showError('Произошла ошибка при загрузке приложения.');
    }
});

// Error display function
function showError(message) {
    const windTitle = document.getElementById('windTitle');
    const windSubtitle = document.getElementById('windSubtitle');

    if (windTitle) windTitle.textContent = '⚠️ Ошибка';
    if (windSubtitle) windSubtitle.textContent = message;
}

// The active worker owns cache rotation. Reload only after an installed update takes control.
if ('serviceWorker' in navigator) {
    const workers = navigator.serviceWorker;
    let hadController = Boolean(workers.controller);
    workers.addEventListener('controllerchange', () => {
        if (!workers.controller) return;
        if (hadController) window.location.reload();
        hadController = true;
    });

    window.addEventListener('load', () => {
        workers.register('./sw.js', { updateViaCache: 'none' })
            .then(registration => registration.update())
            .catch(error => console.warn('Service Worker update check failed:', error));
    });

    // The worker requests a reload after a language change.
    workers.addEventListener('message', event => {
        if (event.data?.type === 'RELOAD') window.location.reload();
    });
}
