// Settings and i18n
import I18nManager from './i18n/I18nManager.js';
import SettingsManager from './settings/SettingsManager.js';
import LocalStorageManager from './settings/LocalStorageManager.js';
import MenuController from './settings/MenuController.js';
import UnitConverter from './utils/UnitConverter.js';

// App modules
import config from './config.js';
import WindUtils from './utils/WindUtils.js';
import WindDataManager from './WindDataManager.js';
import WindStreamManager from './WindStreamManager.js';
import MapController from './MapController.js';
import ForecastManager from './ForecastManager.js';
import WindArrowController from './WindArrowController.js';
import HistoryManager from './HistoryManager.js';
import WindStatistics from './WindStatistics.js';
import NotificationManager from './NotificationManager.js';
import KiteSizeSlider from './KiteSizeSlider.js';
import TodayWindTimeline from './TodayWindTimeline.js';
import WeekWindHistory from './WeekWindHistory.js';
import MonthlyRideableStats from './MonthlyRideableStats.js';
import NavController from './NavController.js';
import ForecastLongPage from './ForecastLongPage.js';
import ForecastAccuracy from './ForecastAccuracy.js';
import ShareButton from './ShareButton.js';
import WindOutlook from './WindOutlook.js';
import InstallBanner from './InstallBanner.js';
import { rippleManager } from './MaterialRipple.js';

class App {
    constructor() {
        // Settings and i18n managers
        this.settingsManager = new SettingsManager();
        this.i18nManager = new I18nManager();
        this.menuController = null; // Будет инициализирован в init()

        // Инициализация всех менеджеров
        this.windDataManager = new WindDataManager();
        this.windStreamManager = new WindStreamManager('/api');
        this.mapController = new MapController();
        this.forecastManager = new ForecastManager(this.i18nManager);
        this.historyManager = new HistoryManager(this.i18nManager);
        this.windStatistics = new WindStatistics();
        this.notificationManager = new NotificationManager(this.i18nManager);
        this.kiteSizeSlider = new KiteSizeSlider(this.i18nManager);
        this.todayWindTimeline = new TodayWindTimeline(this.i18nManager, this.settingsManager);
        this.weekWindHistory = new WeekWindHistory(this.i18nManager);
        this.monthlyRideableStats = new MonthlyRideableStats(this.i18nManager, this.settingsManager);
        this.navController = null;
        this.forecastLongPage = new ForecastLongPage(this.i18nManager);
        this.forecastAccuracy = new ForecastAccuracy(this.i18nManager);
        this.shareButton = new ShareButton(this.i18nManager, this.settingsManager);
        this.windOutlook = new WindOutlook(this.i18nManager, this.settingsManager);
        this.installBanner = new InstallBanner(this.i18nManager, this.notificationManager);

        this.windArrowController = null; // Будет инициализирован после карты
        this.updateInterval = null; // опрос /wind/current; не null = живые обновления включены
        this.windRequest = null; // текущий GET /wind/current (single-flight)
        this.listeners = new AbortController(); // снимает подписки init() в destroy()
        this.historyUpdateInterval = null;
        this.liveCounterInterval = null;
        this.workingHoursCheckInterval = null;
        this.lastUpdateTime = null;
        this.lastWindData = null; // Для перерисовки при изменении единиц
        this.isInitialized = false;

        // Рабочие часы станции (Bangkok time)
        this.workingHours = {
            start: 6,
            end: 19
        };
    }

    async init() {
        try {
            console.log('Инициализация JollyKite App...');

            // === ФАЗА 1: Инициализация настроек и i18n ===

            // 1. Загрузка настроек из LocalStorage
            this.settingsManager.loadSettings();
            console.log('✓ Настройки загружены');

            // Обновить версию в UI из единого источника
            this.updateVersionDisplay();

            // 2. Загрузка всех переводов
            await this.i18nManager.loadTranslations();
            console.log('✓ Переводы загружены');

            // 3. Определение языка (из настроек или браузера)
            let locale = this.settingsManager.getSetting('locale');
            if (!locale) {
                locale = this.i18nManager.detectBrowserLanguage();
                this.settingsManager.setSetting('locale', locale);
            }
            this.i18nManager.setLocale(locale);
            console.log('✓ Язык установлен:', locale);

            // Сохранить локаль для Service Worker (для пуш-уведомлений)
            await LocalStorageManager.saveLocaleForServiceWorker(locale);

            // Перевести всю страницу
            this.i18nManager.translatePage();
            console.log('✓ Страница переведена');

            // Make i18n, settings, and unitConverter available globally for all components
            window.i18n = this.i18nManager;
            window.settings = this.settingsManager;
            window.unitConverter = UnitConverter;
            console.log('✓ Глобальные объекты установлены (i18n, settings, unitConverter)');

            // 4. Инициализация контроллера меню
            this.menuController = new MenuController(
                this.settingsManager,
                this.i18nManager
            );
            if (this.menuController.init()) {
                console.log('✓ Меню настроек инициализировано');
            }

            // 4b. Навигационный роутер: подписку ставим до init(), чтобы поймать первый routeChanged
            const { signal } = this.listeners;
            window.addEventListener('routeChanged', async (e) => {
                const route = e.detail.route;
                if (route === 'forecast') {
                    if (this.forecastLongPage.init()) {
                        await this.forecastLongPage.display();
                    }
                    if (this.forecastAccuracy.init()) {
                        await this.forecastAccuracy.display();
                    }
                } else if (route === 'history') {
                    // Monthly stats already inits on load; refresh just in case unit changed.
                    if (this.monthlyRideableStats) {
                        await this.monthlyRideableStats.display();
                    }
                }
            }, { signal });

            this.navController = new NavController(this.menuController);
            if (this.navController.init()) {
                console.log('✓ Навигационное меню инициализировано');
            }

            // Подписка на изменение единиц измерения
            window.addEventListener('unitChanged', async () => {
                console.log('🔄 Unit changed, refreshing data...');
                // Перерисовать текущие данные о ветре
                if (this.lastWindData) {
                    this.updateWindDisplay(this.lastWindData);
                    this.shareButton.refresh(this.lastWindData.timestamp, this.lastWindData.windDir);
                    this.windOutlook.refresh(this.lastWindData?.timestamp);
                }
                // Перерисовать графики
                await this.loadInitialData();
            }, { signal });

            // Подписка на изменение настроек райдера
            window.addEventListener('riderSettingsChanged', () => {
                console.log('🔄 Rider settings changed, updating display...');
                if (this.lastWindData) {
                    // Re-fetch and re-apply offset for direction calibration changes
                    this.updateWindData().catch(err => {
                        console.error('Error refreshing wind data:', err);
                    });
                    if (this.kiteSizeSlider) {
                        this.kiteSizeSlider.onSettingsChange();
                    }
                }
            }, { signal });

            // === ФАЗА 2: Инициализация основного приложения ===

            // Проверка и обновление видимости секций в зависимости от времени работы станции
            this.updateWorkingHoursVisibility();

            // Инициализация карты
            this.mapController.initMap();
            console.log('✓ Карта инициализирована');

            // Инициализация контроллера стрелки ветра
            this.windArrowController = new WindArrowController(
                this.mapController,
                this.windDataManager
            );
            console.log('✓ Контроллер стрелки ветра создан');

            // Инициализация менеджера прогнозов
            if (!this.forecastManager.init()) {
                console.warn('⚠ Не удалось инициализировать менеджер прогнозов');
            } else {
                console.log('✓ Менеджер прогнозов инициализирован');
            }

            // Инициализация слайдера с размерами кайтов
            if (!this.kiteSizeSlider.init()) {
                console.warn('⚠ Не удалось инициализировать слайдер кайтов');
            } else {
                console.log('✓ Слайдер кайтов инициализирован');
            }

            // Инициализация графика ветра на сегодня
            if (!this.todayWindTimeline.init()) {
                console.warn('⚠ Не удалось инициализировать график ветра на сегодня');
            } else {
                console.log('✓ График ветра на сегодня инициализирован');
            }

            // Инициализация истории ветра за 7 дней
            if (!this.weekWindHistory.init()) {
                console.warn('⚠ Не удалось инициализировать историю ветра за 7 дней');
            } else {
                console.log('✓ История ветра за 7 дней инициализирована');
            }

            // Инициализация месячной статистики катабельных дней
            if (!this.monthlyRideableStats.init()) {
                console.warn('⚠ Не удалось инициализировать месячную статистику');
            } else {
                console.log('✓ Месячная статистика инициализирована');
            }

            // Настройка симуляции ветра для прогнозов
            this.forecastManager.setupSimulation((direction, speed) => {
                this.simulateWind(direction, speed);
            });

            // Проверка доступности истории
            if (!this.historyManager.isStorageAvailable()) {
                console.warn('⚠ История недоступна (localStorage не поддерживается)');
            } else {
                console.log('✓ Менеджер истории готов');
            }

            this.shareButton.init();
            this.windOutlook.init();
            this.i18nManager.on('localeChange', () => {
                if (this.lastWindData) this.updateWindDisplay(this.lastWindData);
            });
            this.installBanner.init();

            // Текущий ветер — сразу, не дожидаясь истории и прогноза
            this.updateWindData().catch(error => {
                console.error('⚠ Ошибка загрузки данных о ветре:', error);
                this.showWindError('Ошибка загрузки данных о ветре');
            });

            // SSE + опрос: включаются/выключаются по видимости вкладки, маршруту и рабочим часам
            document.addEventListener('visibilitychange', () => this.syncWindUpdates(), { signal });
            window.addEventListener('routeChanged', () => this.syncWindUpdates(), { signal });
            this.syncWindUpdates();
            this.startWorkingHoursCheck();

            // Загрузка графиков и прогноза
            await this.loadInitialData();

            // Инициализация кнопки уведомлений (один раз, не при каждом loadInitialData)
            this.setupNotificationButton();

            // Запуск обновления истории (forecast обновляется по-прежнему по таймеру)
            this.startHistoryUpdate();

            // Инициализация Material Design 3 Ripple эффектов
            rippleManager.init();
            console.log('✓ Material Design 3 Ripple эффекты инициализированы');

            this.isInitialized = true;
            console.log('✅ JollyKite App успешно инициализирован');

            return true;
        } catch (error) {
            console.error('❌ Ошибка инициализации приложения:', error);
            return false;
        }
    }

    async loadInitialData() {
        // Текущий ветер грузит init() и живые обновления, здесь — только графики и прогноз
        // Загрузка графика на сегодня (история + прогноз)
        try {
            await this.updateTodayTimeline();
            console.log('✓ График на сегодня загружен');
        } catch (error) {
            console.error('⚠ Ошибка загрузки графика на сегодня:', error);
        }

        // Загрузка истории за 7 дней
        try {
            await this.updateWeekHistory();
            console.log('✓ История за 7 дней загружена');
        } catch (error) {
            console.error('⚠ Ошибка загрузки истории за 7 дней:', error);
        }

        // Загрузка месячной статистики катабельных дней
        try {
            await this.monthlyRideableStats.display();
            console.log('✓ Месячная статистика загружена');
        } catch (error) {
            console.error('⚠ Ошибка загрузки месячной статистики:', error);
        }

        // Загрузка прогноза
        try {
            await this.updateForecast();
            console.log('✓ Прогноз загружен');
        } catch (error) {
            console.error('⚠ Ошибка загрузки прогноза:', error);
            this.forecastManager.showError(error);
        }
    }

    setupNotificationButton() {
        const button = document.getElementById('notificationButton');
        if (!button) return;

        // Update button state
        button.disabled = true;
        this.notificationManager.updateUI(button);

        // Handle button click
        button.addEventListener('click', async () => {
            try {
                button.disabled = true;
                if (button.dataset.notificationAction === 'unsubscribe') {
                    await this.notificationManager.unsubscribe();
                    alert('✓ Вы отписались от уведомлений');
                } else {
                    await this.notificationManager.subscribe();
                    alert('✓ Вы подписались на уведомления о ветре! Вы получите уведомление когда ветер усилится выше 10 узлов (не чаще 1 раза в день)');
                }

                // Update button state
                await this.notificationManager.updateUI(button);
            } catch (error) {
                console.error('Error toggling notifications:', error);
                alert('❌ Ошибка: ' + error.message);
                button.disabled = false;
            }
        });
    }

    /**
     * Connect to SSE stream for real-time wind updates
     */
    connectToWindStream() {
        console.log('🔄 Подключение к потоку real-time обновлений...');

        this.windStreamManager.connect((windData) => {
            try {
                this.applyWindData(windData);
            } catch (error) {
                console.error('Ошибка обработки SSE обновления:', error);
            }
        });

        // Запуск счетчика времени с последнего обновления
        this.startLiveCounter();
    }

    /**
     * GET /wind/current; параллельные вызовы делят один запрос
     */
    updateWindData() {
        if (!this.windRequest) {
            this.windRequest = this.windDataManager.fetchCurrentWindData()
                .then(windData => {
                    this.applyWindData(windData);
                    return windData;
                })
                .catch(error => {
                    console.error('Ошибка обновления данных о ветре:', error);
                    throw error;
                })
                .finally(() => {
                    this.windRequest = null;
                });
        }
        return this.windRequest;
    }

    /**
     * Показать замер из GET или SSE. Замер старше показанного отбрасывается,
     * тот же timestamp только перерисовывается (калибровка), в статистику и историю
     * попадает лишь новый. Возвращает true только для нового замера.
     */
    applyWindData(windData) {
        windData.timestamp = new Date(windData.timestamp);
        const shown = this.lastWindData?.timestamp;
        if (shown && windData.timestamp < shown) {
            return false;
        }
        const isNew = !shown || windData.timestamp > shown;

        this.lastUpdateTime = windData.timestamp;
        windData.safety = this.windDataManager.getWindSafety(windData.windDir, windData.windSpeedKnots);

        // Сохранить данные для перерисовки при изменении единиц
        this.lastWindData = windData;
        this.updateWindDisplay(windData);

        if (this.windArrowController) {
            this.windArrowController.updateWind(windData.windDir, windData.windSpeedKnots);
        }

        this.shareButton.refresh(windData.timestamp, windData.windDir);
        this.windOutlook.refresh(windData.timestamp);
        if (isNew) {
            this.windStatistics.addMeasurement(windData);
            if (this.historyManager.isStorageAvailable()) {
                this.historyManager.saveWindData(windData);
            }
        }
        return isNew;
    }

    updateWindDisplay(windData) {
        // Get current unit setting
        const currentUnit = this.settingsManager.getSetting('windSpeedUnit') || 'knots';
        const unitSymbol = UnitConverter.getUnitSymbol(currentUnit);

        // Обновление скорости ветра: цвет шкалы по узлам, с 30 уз белые цифры на тёмно-красном
        const windSpeedElement = document.getElementById('windSpeed');
        if (windSpeedElement) {
            const shown = Math.round(windData.windSpeedKnots);
            windSpeedElement.textContent = Math.round(UnitConverter.convert(windData.windSpeedKnots, 'knots', currentUnit));
            windSpeedElement.style.color = shown >= 30 ? '#fff' : WindUtils.getSpeedColor(shown);
            const plate = document.getElementById('windSpeedPlate');
            if (plate) {
                plate.style.background = shown >= 30 ? '#8B0000' : 'transparent';
                plate.style.padding = shown >= 30 ? '0 14px' : '0';
            }
        }

        // Обновление единиц измерения
        const windSpeedUnitElement = document.getElementById('windSpeedUnit');
        if (windSpeedUnitElement) {
            windSpeedUnitElement.textContent = unitSymbol;
        }

        // Обновление единицы измерения в заголовке графика
        const todayTimelineUnitElement = document.getElementById('todayTimelineUnit');
        if (todayTimelineUnitElement) {
            todayTimelineUnitElement.textContent = `(${unitSymbol})`;
        }

        // Обновление рекомендаций по размеру кайта (всегда в узлах)
        if (this.kiteSizeSlider) {
            this.kiteSizeSlider.updateRecommendations(windData.windSpeedKnots);
        }

        // Обновление индикатора на градиентном баре (позиция всегда в узлах - привязана к цветовым зонам)
        const windSpeedIndicator = document.getElementById('windSpeedIndicator');
        if (windSpeedIndicator) {
            const maxSpeed = 33;
            const speed = Math.min(windData.windSpeedKnots, maxSpeed);
            const percentage = (speed / maxSpeed) * 100;
            windSpeedIndicator.style.left = `${percentage}%`;
        }

        // Обновление меток шкалы градиентного бара
        this.updateWindBarLabels(currentUnit);

        // Порывы, время замера и предупреждение об опасном ветре
        const gustLine = document.getElementById('windGustLine');
        if (gustLine) {
            gustLine.textContent = windData.windGustKnots === null || windData.windGustKnots === undefined ? ''
                : this.i18nManager.t('summary.gusts', {
                    value: Math.round(UnitConverter.convert(windData.windGustKnots, 'knots', currentUnit)),
                    unit: this.i18nManager.t(currentUnit === 'ms' ? 'units.msShort' : 'units.knotsShort')
                });
        }

        const windTime = document.getElementById('windTime');
        if (windTime) {
            const format = options => new Intl.DateTimeFormat(this.i18nManager.getFullLocale(), { timeZone: 'Asia/Bangkok', ...options })
                .format(windData.timestamp);
            windTime.textContent = `${format({ day: 'numeric', month: 'long' })} · ${format({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
        }

        const warning = document.getElementById('windWarning');
        const warningText = document.getElementById('windWarningText');
        if (warning && warningText) {
            const offshore = windData.safety?.isOffshore && this.i18nManager.t('summary.offshore');
            const extreme = windData.windSpeedKnots > config.windSafety.speeds.extreme
                && this.i18nManager.t('wind.categories.extreme.title');
            warningText.textContent = [offshore, extreme].filter(Boolean).join(' · ');
            warning.hidden = !warningText.textContent;
        }

        for (const id of ['windTitle', 'windSubtitle']) {
            const status = document.getElementById(id);
            if (status) status.textContent = '';
        }
    }

    updateWindBarLabels(currentUnit) {
        const labelsContainer = document.getElementById('windBarLabels');
        if (!labelsContainer) return;

        const knotValues = [0, 10, 20, 30];
        const spans = labelsContainer.querySelectorAll('span');
        if (spans.length !== knotValues.length) return;

        knotValues.forEach((knots, i) => {
            spans[i].textContent = `${Math.round(UnitConverter.convert(knots, 'knots', currentUnit))}`;
        });
    }

    async updateForecast() {
        try {
            this.forecastManager.showLoading();
            const forecastData = await this.windDataManager.fetchWindForecast();
            this.forecastManager.displayForecast(forecastData);
        } catch (error) {
            this.forecastManager.showError(error);
            throw error;
        }
    }

    async updateTodayTimeline() {
        try {
            await this.todayWindTimeline.displayTimeline();
        } catch (error) {
            console.error('Error updating today timeline:', error);
            this.todayWindTimeline.showError(error);
        }
    }

    async updateWeekHistory() {
        try {
            await this.weekWindHistory.displayHistory();
        } catch (error) {
            console.error('Error updating week history:', error);
            this.weekWindHistory.showError(error);
        }
    }

    simulateWind(direction, speed) {
        console.log(`Симуляция ветра: ${speed} узлов, направление ${direction}°`);
        
        // Симуляция данных
        const simulatedData = {
            windSpeedKnots: speed,
            windDir: direction,
            windGustKnots: speed * 1.2,
            windDirAvg: direction,
            temperature: 85, // Фиксированная температура для симуляции
            humidity: 65,
            pressure: 30.1,
            timestamp: new Date()
        };
        
        // Получение информации о безопасности
        const safety = this.windDataManager.getWindSafety(direction, speed);
        simulatedData.safety = safety;
        
        // Обновление отображения
        this.updateWindDisplay(simulatedData);
        
        // Обновление стрелки
        if (this.windArrowController) {
            this.windArrowController.updateWind(direction, speed);
        }
    }

    showWindError(message) {
        const windTitle = document.getElementById('windTitle');
        const windSubtitle = document.getElementById('windSubtitle');

        if (windTitle) windTitle.textContent = `⚠️ ${this.i18nManager.t('app.error')}`;
        if (windSubtitle) windSubtitle.textContent = message;
    }

    /**
     * Start periodic history update (wind updates come via SSE)
     */
    startHistoryUpdate() {
        // Обновление графика ветра на сегодня каждые 5 минут
        this.historyUpdateInterval = setInterval(async () => {
            try {
                await this.updateTodayTimeline();
                console.log('✓ График на сегодня обновлен');
            } catch (error) {
                console.error('Ошибка обновления графика на сегодня:', error);
            }
        }, 5 * 60 * 1000); // 5 минут

        console.log('✓ Периодическое обновление истории запущено (каждые 5 минут)');
    }

    /**
     * Start LIVE counter showing data timestamp
     */
    startLiveCounter() {
        const counterElement = document.getElementById('updateCountdown');
        if (!counterElement) return;

        // Don't initialize lastUpdateTime here - it will be set from server data

        // Update counter every second
        this.liveCounterInterval = setInterval(() => {
            if (!this.lastUpdateTime) {
                counterElement.textContent = this.i18nManager.t('app.loading');
                return;
            }

            // Calculate seconds ago
            const now = new Date();
            const secondsAgo = Math.floor((now - this.lastUpdateTime) / 1000);

            // Format time as HH:MM
            const hours = this.lastUpdateTime.getHours().toString().padStart(2, '0');
            const minutes = this.lastUpdateTime.getMinutes().toString().padStart(2, '0');

            // Show different messages based on how long ago
            let displayText;
            if (secondsAgo < 60) {
                const secondsText = this.i18nManager.t('info.secondsAgo');
                displayText = `${secondsAgo}${secondsText}`;
            } else if (secondsAgo < 3600) {
                const minutesAgo = Math.floor(secondsAgo / 60);
                const minutesText = this.i18nManager.t('info.minutesAgo');
                displayText = `${minutesAgo}${minutesText}`;
            } else {
                const atText = this.i18nManager.t('info.at');
                displayText = `${atText} ${hours}:${minutes}`;
            }

            counterElement.textContent = displayText;
        }, 1000);

        console.log('✓ LIVE счетчик запущен');
    }

    /**
     * Check if current time is within working hours (6:00-19:00 Bangkok time)
     */
    isWithinWorkingHours() {
        const bangkokTime = new Date().toLocaleString('en-US', {
            timeZone: 'Asia/Bangkok',
            hour12: false
        });
        const hour = parseInt(new Date(bangkokTime).getHours());
        return hour >= this.workingHours.start && hour < this.workingHours.end;
    }

    /**
     * Update visibility of sections based on working hours
     */
    updateWorkingHoursVisibility() {
        const isWorking = this.isWithinWorkingHours();

        const offlineNotice = document.getElementById('offlineNotice');
        const currentWindSection = document.getElementById('currentWindSection');
        const mapSection = document.getElementById('mapSection');

        if (isWorking) {
            // Рабочие часы: показываем данные о ветре и карту, скрываем уведомление
            if (offlineNotice) offlineNotice.style.display = 'none';
            if (currentWindSection) currentWindSection.style.display = 'block';
            if (mapSection) mapSection.style.display = 'block';
        } else {
            // Не рабочие часы: скрываем данные о ветре и карту, показываем уведомление
            if (offlineNotice) offlineNotice.style.display = 'block';
            if (currentWindSection) currentWindSection.style.display = 'none';
            if (mapSection) mapSection.style.display = 'none';
        }

        console.log(`📅 Статус станции: ${isWorking ? 'Работает' : 'Не работает'} (проверка рабочих часов 6:00-19:00)`);
    }

    /**
     * Start periodic check of working hours
     */
    startWorkingHoursCheck() {
        // Проверка каждую минуту: начало/конец рабочих часов включает/выключает живые обновления
        this.workingHoursCheckInterval = setInterval(() => {
            this.updateWorkingHoursVisibility();
            this.syncWindUpdates();
        }, 60000);

        console.log('✓ Проверка рабочих часов запущена (каждую минуту)');
    }

    /**
     * SSE + опрос GET каждые config.intervals.autoUpdate — только когда вкладка видна,
     * открыта главная и идут рабочие часы. При включении — сразу свежий запрос.
     */
    syncWindUpdates() {
        const wanted = !document.hidden
            && this.navController?.currentRoute === 'home'
            && this.isWithinWorkingHours();
        if (wanted === Boolean(this.updateInterval)) return;

        if (wanted) {
            console.log('🌅 Живые обновления ветра включены');
            this.connectToWindStream();
            // сбой опроса не затирает показанный замер — его возраст виден в LIVE счетчике
            const refresh = () => this.updateWindData().catch(() => {
                if (!this.lastWindData) this.showWindError('Ошибка загрузки данных о ветре');
            });
            this.updateInterval = setInterval(refresh, config.intervals.autoUpdate);
            refresh();
        } else {
            console.log('🌙 Живые обновления ветра остановлены');
            this.stopWindUpdates();
        }
    }

    stopWindUpdates() {
        clearInterval(this.updateInterval);
        this.updateInterval = null;
        this.windStreamManager.disconnect();
        clearInterval(this.liveCounterInterval);
        this.liveCounterInterval = null;
    }

    stopAutoUpdate() {
        // SSE, опрос и LIVE счетчик
        this.stopWindUpdates();

        // Stop history updates
        if (this.historyUpdateInterval) {
            clearInterval(this.historyUpdateInterval);
            this.historyUpdateInterval = null;
            console.log('Обновление истории остановлено');
        }

        // Stop working hours check
        if (this.workingHoursCheckInterval) {
            clearInterval(this.workingHoursCheckInterval);
            this.workingHoursCheckInterval = null;
            console.log('Проверка рабочих часов остановлена');
        }
    }

    // Методы для работы с историей
    getWindHistory(hours = 24) {
        return this.historyManager.getHistoryByPeriod(hours);
    }

    getWindStatistics(hours = 24) {
        return this.historyManager.getWindStatistics(hours);
    }

    exportHistoryJSON(hours = null) {
        return this.historyManager.exportHistoryJSON(hours);
    }

    exportHistoryCSV(hours = null) {
        return this.historyManager.exportHistoryCSV(hours);
    }

    clearHistory() {
        return this.historyManager.clearHistory();
    }

    // Методы для работы со статистикой
    getStatisticsCacheInfo() {
        return this.windStatistics.getCacheInfo();
    }

    clearStatisticsCache() {
        this.windStatistics.clearHistory();
        console.log('✓ Кеш статистики очищен');
    }

    // Методы для внешнего управления
    async refreshData() {
        if (!this.isInitialized) return false;
        
        try {
            await this.updateWindData();
            await this.updateForecast();
            return true;
        } catch (error) {
            console.error('Ошибка обновления данных:', error);
            return false;
        }
    }

    /**
     * Update version display in UI from version.json (single source of truth)
     */
    async updateVersionDisplay() {
        let version = SettingsManager.DEFAULT_SETTINGS.version;
        try {
            const response = await fetch('/version.json');
            if (response.ok) {
                const data = await response.json();
                version = data.version;
            }
        } catch (e) {
            // Fallback to SettingsManager default
        }
        document.querySelectorAll('.app-version').forEach(el => {
            el.textContent = `JollyKite v${version}`;
        });
        document.querySelectorAll('.version-number').forEach(el => {
            el.textContent = `v${version}`;
        });
        console.log('✓ Версия приложения:', version);
    }

    destroy() {
        console.log('Завершение работы JollyKite App...');
        
        // Остановка автообновления и подписок init()
        this.stopAutoUpdate();
        this.listeners.abort();

        // Очистка карты
        this.mapController.destroy();
        
        // Очистка менеджеров
        if (this.windArrowController) {
            this.windArrowController.clear();
        }
        
        this.forecastManager.clear();
        
        this.isInitialized = false;
        console.log('✅ JollyKite App завершен');
    }
}

export default App;
