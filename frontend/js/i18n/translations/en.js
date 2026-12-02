/**
 * English translations for JollyKite
 */
export default {
  summary: {
    gusts: 'Gusts up to {value} {unit}',
    change: '{value} {unit} in 30 min',
    flat: 'No change in 30 min',
    stable: 'Direction steady',
    variable: 'Direction variable',
    changing: 'Direction shifting',
    wave: 'wave ~{value} m',
    offshore: 'Offshore wind',
  },
  share: {
    button: 'Share the wind',
    copied: 'Link copied',
  },
  install: {
    installText: 'Add the wind app to your home screen',
    installButton: 'Install',
    iosText: 'Install: tap Share, then “Add to Home Screen”',
    pushText: 'Get an alert when the wind is rideable',
    pushButton: 'Enable',
  },

  // General
  app: {
    title: 'Pak Nam Pran Kitesurfing - Wind Forecast 🏄‍♂️',
    description: 'Wind forecast and kitesurfing conditions for Pak Nam Pran, Thailand. Live wind data, safety info and weather for kitesurfers.',
    subtitle: 'Real-time wind data',
    loading: 'Loading...',
    error: 'Error',
    retry: 'Retry',
    footer: '© 2026. Made with ❤️ for kitesurfers',
  },

  // Settings menu
  nav: {
    home: 'Wind now',
    forecast: 'Forecast',
    history: 'History',
    settings: 'Settings',
  },

  menu: {
    title: 'Settings',
    language: 'Language',
    units: 'Wind Speed Units',
    notifications: 'Notifications',
    riderPreferences: 'Rider Settings',
    boardType: 'Board Type',
    twintip: 'Twintip',
    hydrofoil: 'Kite Foil',
    wingfoil: 'Wing Foil',
    riderWeight: 'Rider Weight (kg)',
    weightHint: 'Used to calculate optimal kite size',
    close: 'Close',
    feedback: 'Feedback',
  },

  // Units
  units: {
    knots: 'Knots',
    metersPerSecond: 'Meters per second',
    knotsShort: 'kn',
    msShort: 'm/s',
  },

  // Wind directions
  wind: {
    directions: {
      N: 'N',
      NE: 'NE',
      E: 'E',
      SE: 'SE',
      S: 'S',
      SW: 'SW',
      W: 'W',
      NW: 'NW',
    },
    categories: {
      calm: {
        title: 'Calm',
        subtitle: 'No wind',
      },
      light: {
        title: 'Light wind',
        subtitle: 'Good for beginners',
      },
      moderate: {
        title: 'Moderate wind',
        subtitle: 'Perfect conditions!',
      },
      strong: {
        title: 'Strong wind',
        subtitle: 'For experienced riders',
      },
      extreme: {
        title: 'Extreme wind',
        subtitle: 'Dangerous!',
      },
    },
    safety: {
      veryWeak: 'Very weak wind',
      weak: 'Weak wind',
      moderate: 'Moderate',
      good: 'Good conditions',
      excellent: 'Perfect conditions!',
      dangerous: 'Dangerous!',
    },
  },

  // Trends
  trends: {
    loading: 'Loading...',
    noData: 'No data',
    stable: 'Stable',
    increasing: 'Increasing',
    decreasing: 'Decreasing',
    veryStable: 'Very stable',
    slightlyIncreasing: 'Slightly increasing',
    slightlyDecreasing: 'Slightly decreasing',
    for30min: 'over 30 min',
    accumulatingData: 'Accumulating data...',
    strengthening: 'Strengthening',
    weakening: 'Weakening',
    directionStable: 'Direction stable',
    directionVariable: 'Direction variable',
    directionChanging: 'Direction changing',
  },

  // Notifications
  notifications: {
    subscribe: 'Subscribe to wind alerts',
    unsubscribe: 'Unsubscribe from alerts',
    notSupported: 'Notifications not supported',
    blocked: 'Notifications blocked',
    subscribed: 'You are subscribed',
    notSubscribed: 'Not subscribed',
    enable: 'Enable notifications',
    disable: 'Disable notifications',
    description: 'Get notified when wind is steady above 10 knots for 20 minutes (max once per day)',
  },

  // Forecast
  forecast: {
    loading: 'Loading wind forecast...',
    loadingError: 'Forecast loading error',
    title: '3-Day Wind Forecast',
    today: 'Today',
    tomorrow: 'Tomorrow',
    dayAfterTomorrow: 'Day after tomorrow',
    hours: 'Hours',
    wind: 'Wind',
    waves: 'Waves',
    rain: 'Rain',
    maxWind: 'Max wind',
    avgWind: 'Avg wind',
    noData: 'No forecast data',
    usingModel: 'Model',
    longTitle: '10-Day Wind Forecast',
  },

  // History
  history: {
    loading: 'Loading history...',
    todayTimeline: "Today's Wind Timeline",
    weekHistory: '7-Day Wind History',
    noData: 'No historical data',
    average: 'Average',
    maximum: 'Maximum',
    minimum: 'Minimum',
    actual: 'Actual',
    forecast: 'Forecast',
    loadingError: 'Loading error',
    monthly: {
      title: '📅 Rideable days by month',
      noData: 'No data for previous months yet',
      daysShort: 'd',
      hoursShort: 'h',
      kg: 'kg',
      range: 'your wind',
      averageTitle: 'Average by calendar month',
      averageHint: 'Averaged over complete months across all years — for trip planning',
      breakdownTitle: 'Month-by-month breakdown',
      yearsShort: 'y',
    },
    accuracy: {
      title: '🎯 Forecast Model Accuracy',
      noData: 'Backtest has not been run yet',
      run: 'Run backtest (2 years)',
      refresh: 'Refresh backtest',
      running: 'Running… (5–15 min)',
      evalShort: 'eval.',
      bias: 'Bias',
      dir: 'dir',
      hint: 'RMSE/MAE — mean speed error; Bias > 0 — model overestimates; dir — mean direction error.',
    },
  },

  // Kite recommendations
  kite: {
    recommendation: 'Size Recommendation',
    recommendationHint: '💡 Numbers show recommended rider weight for current conditions',
    size: 'Size',
    rider: 'Rider',
    optimal: 'Perfect!',
    good: 'Good',
    acceptable: 'Acceptable',
    tooSmall: 'Too small',
    tooLarge: 'Too large',
    tooLight: 'Light wind',
    tooStrong: 'Strong wind',
    tooWeak: 'Too weak wind',
    none: 'Not suitable',
    kg: 'kg',
    optimalChoice: 'Optimal',
    // Wind-based recommendations
    veryWeak: '🏖️ Too weak wind for kitesurfing',
    lightWind: '💨 Light wind - need large kite (14-17m)',
    goodConditions: '✨ Good conditions - medium kite (11-14m)',
    excellentConditions: '🔥 Excellent conditions - small kite (9-12m)',
    strongWind: '💪 Strong wind - small kite (8-9m)',
    veryStrong: '⚠️ Very strong wind - for experienced riders!',
  },

  // Wind info
  info: {
    currentWind: 'Current Wind',
    speed: 'Speed',
    direction: 'Direction',
    gust: 'Gusts',
    maxGust: 'Max today',
    trend: 'Trend',
    lastUpdate: 'Last update',
    live: 'Live',
    ago: 'ago',
    secondsAgo: 's ago',
    minutesAgo: 'm ago',
    at: 'at',
    stationOffline: 'Station Offline',
    offlineNoticeText: 'Wind data is collected only from <strong>6:00 to 19:00</strong> (Thailand time).<br>Please return during working hours for current data.',
    offshore: 'Offshore',
    onshore: 'Onshore',
    sideshore: 'Sideshore',
    dangerOffshore: '⚠️ DANGER • Offshore',
  },

  // Days of week
  days: {
    monday: 'Monday',
    tuesday: 'Tuesday',
    wednesday: 'Wednesday',
    thursday: 'Thursday',
    friday: 'Friday',
    saturday: 'Saturday',
    sunday: 'Sunday',
    mon: 'Mon',
    tue: 'Tue',
    wed: 'Wed',
    thu: 'Thu',
    fri: 'Fri',
    sat: 'Sat',
    sun: 'Sun',
  },

  // Months
  months: {
    january: 'January',
    february: 'February',
    march: 'March',
    april: 'April',
    may: 'May',
    june: 'June',
    july: 'July',
    august: 'August',
    september: 'September',
    october: 'October',
    november: 'November',
    december: 'December',
  },

  // Working hours
  workingHours: {
    title: 'Working Hours',
    open: 'Open',
    closed: 'Closed',
    opensAt: 'Opens at',
    closesAt: 'Closes at',
  },
};
