/* ============================================================================
   VERBLOOM — GUI ΠΛΟΗΓΗΣΗ, ARIA LIVE OUTPUT (iOS ζωντανή εκφώνηση / VoiceOver / εκφώνηση κειμένου)
   & ΦΩΝΗΤΙΚΕΣ ΕΝΤΟΛΕΣ ΜΙΚΡΟΦΩΝΟΥ (SpeechRecognition)
   ============================================================================ */

document.addEventListener('DOMContentLoaded', () => {
  const screens = {
    auth: document.getElementById('screen-auth'),
    quiz: document.getElementById('screen-quiz'),
    hub: document.getElementById('screen-hub'),
    mgForbidden: document.getElementById('screen-mg-forbidden'),
    mgDefend: document.getElementById('screen-mg-defend'),
    mgSimulator: document.getElementById('screen-mg-simulator'),
    game: document.getElementById('screen-game'),
    chat: document.getElementById('screen-chat'),
    therapist: document.getElementById('screen-therapist'),
  };

  const overlays = {
    voice: document.getElementById('overlay-voice'),
    settings: document.getElementById('overlay-settings'),
    rules: document.getElementById('overlay-game-rules'),
  };
  let overlayReturnFocus = null;
  Object.values(screens).forEach((screen) => {
    if (!screen) return;
    const active = screen.classList.contains('is-active');
    screen.inert = !active;
    screen.setAttribute('aria-hidden', String(!active));
  });
  Object.values(overlays).forEach((overlay) => { if (overlay) overlay.inert = true; });

  const userTabBar = document.getElementById('user-tabbar');
  const userTabButtons = document.querySelectorAll('.user-tab-btn[data-user-tab]');
  const screenViewport = document.querySelector('.screen-viewport');
  let selectedRole = 'user'; // 'user' | 'therapist'
  let authToken = null; // Keep bearer credentials in memory only.
  let authMode = 'login';
  let authBusy = false;
  let currentSubscription = null;
  let activeGameAssignments = [];
  let localTrainingReport = { xp: 0, completed: 0, messages: 0, by_mode: {} };
  const TRAINING_SETTINGS_KEY = 'noema_training_settings';
  const TRAINING_SETTING_OPTIONS = {
    language: [{ value: 'el', label: 'Ελληνικά' }],
    challenge: [{ value: 'gentle', label: 'Ήπιο' }, { value: 'balanced', label: 'Ισορροπημένο' }, { value: 'advanced', label: 'Προχωρημένο' }],
    responseDetail: [{ value: 'auto', label: 'Αυτόματο (βάσει πρόκλησης)' }, { value: 'brief', label: 'Σύντομο' }, { value: 'balanced', label: 'Ισορροπημένο' }, { value: 'detailed', label: 'Αναλυτικό' }],
    dailyGoal: [{ value: 5, label: '5 λεπτά' }, { value: 10, label: '10 λεπτά' }, { value: 15, label: '15 λεπτά' }, { value: 20, label: '20 λεπτά' }],
  };
  let trainingSettings = (() => {
    const defaults = { language: 'el', challenge: 'balanced', responseDetail: 'auto', dailyGoal: 10 };
    try {
      const saved = JSON.parse(localStorage.getItem(TRAINING_SETTINGS_KEY) || '{}');
      return {
        language: TRAINING_SETTING_OPTIONS.language.some((item) => item.value === saved.language) ? saved.language : defaults.language,
        challenge: TRAINING_SETTING_OPTIONS.challenge.some((item) => item.value === saved.challenge) ? saved.challenge : defaults.challenge,
        responseDetail: TRAINING_SETTING_OPTIONS.responseDetail.some((item) => item.value === saved.responseDetail) ? saved.responseDetail : defaults.responseDetail,
        dailyGoal: TRAINING_SETTING_OPTIONS.dailyGoal.some((item) => item.value === Number(saved.dailyGoal)) ? Number(saved.dailyGoal) : defaults.dailyGoal,
      };
    } catch (_) { return defaults; }
  })();
  function renderTrainingSettings() {
    document.querySelectorAll('[data-training-setting]').forEach((control) => {
      const key = control.dataset.trainingSetting;
      const value = trainingSettings[key];
      const option = TRAINING_SETTING_OPTIONS[key]?.find((item) => item.value === value);
      if (control instanceof HTMLSelectElement) { if (option) control.value = String(value); return; }
      const valueEl = control.querySelector('[data-setting-value]');
      if (option && valueEl) {
        valueEl.textContent = `${option.label} ›`;
        control.setAttribute('aria-label', `${control.dataset.settingLabel}: ${option.label}. Πάτησε για αλλαγή.`);
      }
    });
    const goalLabel = document.querySelector('#screen-hub .daily-goal-label');
    if (goalLabel) goalLabel.textContent = `Στόχος ημέρας: ${trainingSettings.dailyGoal} λεπτά`;
    renderDailyGoalProgress();
  }
  let localProfile = (() => {
    try { return JSON.parse(localStorage.getItem('noema_local_profile') || '{}'); }
    catch (_) { return {}; }
  })();
  if (localProfile.role === 'therapist' || localProfile.role === 'user') selectedRole = localProfile.role;

  const DAILY_PRACTICE_KEY = 'verbloom_daily_practice_';
  const PRACTICE_SCREENS = new Set(['chat', 'mgForbidden', 'mgDefend', 'mgSimulator', 'game']);
  let dailyPracticeOwner = null;
  let dailyPractice = { date: '', seconds: 0 };
  let lastPracticeInteraction = Date.now();
  let lastPracticeTick = Date.now();
  function localDateKey() {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  }
  function ensureDailyPractice() {
    const owner = String(localProfile.id || 'guest');
    const today = localDateKey();
    if (owner !== dailyPracticeOwner) {
      dailyPracticeOwner = owner;
      try { dailyPractice = JSON.parse(localStorage.getItem(`${DAILY_PRACTICE_KEY}${owner}`) || 'null') || { date: today, seconds: 0 }; }
      catch (_) { dailyPractice = { date: today, seconds: 0 }; }
    }
    if (dailyPractice.date !== today || !Number.isFinite(dailyPractice.seconds) || dailyPractice.seconds < 0) {
      dailyPractice = { date: today, seconds: 0 };
    }
    return dailyPractice;
  }
  function renderDailyGoalProgress() {
    const progress = document.getElementById('daily-goal-progress');
    const fill = document.getElementById('daily-goal-progress-fill');
    const value = document.querySelector('#screen-hub .daily-goal-value');
    if (!progress || !fill || !value) return;
    const seconds = ensureDailyPractice().seconds;
    const goalSeconds = trainingSettings.dailyGoal * 60;
    const ratio = goalSeconds > 0 ? Math.min(1, seconds / goalSeconds) : 0;
    const percent = Math.round(ratio * 100);
    const roundedSeconds = Math.round(seconds);
    const elapsed = roundedSeconds < 60
      ? `${roundedSeconds} δευτ.`
      : (() => { const minutes = Math.round(roundedSeconds / 60); return `${minutes} ${minutes === 1 ? 'λεπτό' : 'λεπτά'}`; })();
    const display = `${elapsed} από ${trainingSettings.dailyGoal} λεπτά`;
    fill.style.width = `${percent}%`;
    progress.setAttribute('aria-valuemax', String(goalSeconds));
    progress.setAttribute('aria-valuenow', String(Math.min(seconds, goalSeconds)));
    progress.setAttribute('aria-valuetext', display);
    value.textContent = display;
  }
  function isPracticeActive() {
    return document.visibilityState === 'visible'
      && Object.entries(screens).some(([name, screen]) => PRACTICE_SCREENS.has(name) && screen?.classList.contains('is-active'));
  }
  function notePracticeInteraction(event) {
    const activeScreen = Object.values(screens).find((screen) => screen?.classList.contains('is-active'));
    const activeName = Object.keys(screens).find((name) => screens[name] === activeScreen);
    if (!activeScreen || !PRACTICE_SCREENS.has(activeName)) return;
    if (event?.target && !activeScreen.contains(event.target)) return;
    lastPracticeInteraction = Date.now();
  }
  ['pointerdown', 'keydown', 'input', 'touchstart'].forEach((type) => document.addEventListener(type, notePracticeInteraction, { passive: true }));
  document.addEventListener('visibilitychange', () => { lastPracticeTick = Date.now(); });
  window.setInterval(() => {
    const now = Date.now();
    const elapsed = Math.min(10, Math.max(0, (now - lastPracticeTick) / 1000));
    lastPracticeTick = now;
    if (isPracticeActive() && now - lastPracticeInteraction <= 90000 && elapsed > 0) {
      const state = ensureDailyPractice();
      state.seconds += elapsed;
      try { localStorage.setItem(`${DAILY_PRACTICE_KEY}${dailyPracticeOwner}`, JSON.stringify(state)); } catch (_) {}
    } else {
      ensureDailyPractice();
    }
    renderDailyGoalProgress();
  }, 5000);

  // ==========================================================================
  // ΠΡΟΣΒΑΣΙΜΟΤΗΤΑ: ΕΓΓΕΝΕΣ iOS LIVE SPEECH / VOICEOVER / OS εκφώνηση κειμένου + ΜΙΚΡΟΦΩΝΟ
  // Δεν παράγει δικό του εκφώνηση κειμένου — ενημερώνει ARIA live regions & DOM labels ώστε
  // να διαβάζεται από το iOS ζωντανή εκφώνηση / VoiceOver / εκφώνηση κειμένου της συσκευής,
  // ενώ χρησιμοποιεί το μικρόφωνο (SpeechRecognition) για φωνητική μετακίνηση.
  // ==========================================================================
  const STORAGE_BLIND_KEY = 'noema_blind_mode';
  const A11Y_PREFERENCES_KEY = 'verbloom_accessibility_preferences';
  const systemHighContrast = window.matchMedia?.('(prefers-contrast: more)')?.matches || false;
  const systemReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches || false;
  let accessibilityPreferences = (() => {
  const defaults = { highContrast: systemHighContrast, colorScheme: 'standard', largeTargets: false, largeText: false, reducedMotion: systemReducedMotion, statusShapes: false };
    try {
      const saved = JSON.parse(localStorage.getItem(A11Y_PREFERENCES_KEY) || '{}');
      const migratedScheme = ['protanopia', 'deuteranopia', 'tritanopia', 'grayscale'].includes(saved.colorScheme)
        ? saved.colorScheme : (saved.colorSafe ? 'deuteranopia' : 'standard');
      return { ...Object.fromEntries(Object.keys(defaults).filter((key) => key !== 'colorScheme').map((key) => [key, typeof saved[key] === 'boolean' ? saved[key] : defaults[key]])), colorScheme: migratedScheme };
    } catch (_) { return defaults; }
  })();

  function applyAccessibilityPreferences() {
    const classes = {
      highContrast: 'a11y-high-contrast',
      largeTargets: 'a11y-large-targets',
      largeText: 'a11y-large-text',
      reducedMotion: 'a11y-reduced-motion',
      statusShapes: 'a11y-status-shapes',
    };
    Object.entries(classes).forEach(([key, className]) => document.body.classList.toggle(className, accessibilityPreferences[key]));
    ['protanopia', 'deuteranopia', 'tritanopia', 'grayscale'].forEach((scheme) => document.body.classList.toggle(`a11y-color-${scheme}`, accessibilityPreferences.colorScheme === scheme));
    document.body.classList.toggle('a11y-color-safe', accessibilityPreferences.colorScheme !== 'standard');
    Object.keys(classes).forEach((key) => {
      const checkbox = document.getElementById(`a11y-option-${({ highContrast: 'contrast', largeTargets: 'targets', largeText: 'text', reducedMotion: 'motion', statusShapes: 'shapes' })[key]}`);
      if (checkbox) checkbox.checked = accessibilityPreferences[key];
    });
    const colorScheme = document.getElementById('a11y-option-color-scheme');
    if (colorScheme) colorScheme.value = accessibilityPreferences.colorScheme;
    localStorage.setItem(A11Y_PREFERENCES_KEY, JSON.stringify(accessibilityPreferences));
  }

  const a11yPreferenceControls = {
    highContrast: 'a11y-option-contrast',
    largeTargets: 'a11y-option-targets',
    largeText: 'a11y-option-text',
    reducedMotion: 'a11y-option-motion',
    statusShapes: 'a11y-option-shapes',
  };
  Object.entries(a11yPreferenceControls).forEach(([key, id]) => {
    document.getElementById(id)?.addEventListener('change', (event) => {
      accessibilityPreferences[key] = event.currentTarget.checked;
      applyAccessibilityPreferences();
    });
  });
  document.getElementById('a11y-option-color-scheme')?.addEventListener('change', (event) => {
    accessibilityPreferences.colorScheme = event.currentTarget.value;
    applyAccessibilityPreferences();
  });
  applyAccessibilityPreferences();

  const liveRegion = document.getElementById('a11y-live-region');
  const a11yBar = document.getElementById('a11y-active-bar');
  const a11yCaption = document.getElementById('a11y-caption');
  const authA11yBtn = document.getElementById('btn-auth-a11y');
  const authA11yPill = document.getElementById('auth-a11y-pill');
  const blindSwitch = document.getElementById('switch-blind-mode');
  const a11yMicBtn = document.getElementById('btn-a11y-mic');

  let blindMode = localStorage.getItem(STORAGE_BLIND_KEY) === 'true';
  let focusedEl = null;

  // --- Αναγνώριση Φωνητικών Εντολών Μικροφώνου (el-GR) ---
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let voiceNavWanted = false;
  let recognitionActive = false;

  /**
   * Στέλνει το μήνυμα στο ARIA Live Region + ορατή μπάρα ώστε το iOS ζωντανή εκφώνηση,
   * το VoiceOver ή το Text-to-Speech της συσκευής να το αποδώσει εγγενώς.
   */
  function announceToOS(text, { force = false } = {}) {
    if ((!blindMode && !force) || !text) return;
    const clean = text.replace(/\s+/g, ' ').trim();
    if (!clean) return;

    if (a11yCaption) a11yCaption.textContent = clean;
    if (liveRegion) {
      liveRegion.textContent = '';
      setTimeout(() => {
        liveRegion.textContent = clean;
      }, 25);
    }
  }

  function updateMicUi() {
    if (!a11yMicBtn) return;
    a11yMicBtn.classList.toggle('is-listening', voiceNavWanted);
    a11yMicBtn.setAttribute('aria-pressed', String(voiceNavWanted));
    a11yMicBtn.textContent = voiceNavWanted ? 'Ακούω...' : 'Μικρόφωνο';
  }

  function startVoiceCommands() {
    if (!SpeechRec || !blindMode) return;
    voiceNavWanted = true;
    updateMicUi();

    if (!recognition) {
      recognition = new SpeechRec();
      recognition.lang = 'el-GR';
      recognition.continuous = true;
      recognition.interimResults = false;

      recognition.onstart = () => {
        recognitionActive = true;
      };

      recognition.onresult = (event) => {
        const last = event.results[event.results.length - 1];
        if (!last || !last.isFinal) return;
        const transcript = last[0]?.transcript?.trim();
        if (transcript) {
          handleVoiceCommand(transcript);
        }
      };

      recognition.onerror = (event) => {
        recognitionActive = false;
        if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
          voiceNavWanted = false;
          updateMicUi();
          announceToOS('Δεν δόθηκε άδεια μικροφώνου για φωνητική μετακίνηση.', { force: true });
        }
      };

      recognition.onend = () => {
        recognitionActive = false;
        if (blindMode && voiceNavWanted) {
          setTimeout(() => {
            try {
              if (blindMode && voiceNavWanted && !recognitionActive) {
                recognition.start();
              }
            } catch (_) {
              // Αγνόηση αν ήδη ξεκινά
            }
          }, 220);
        }
      };
    }

    if (!recognitionActive) {
      try {
        recognition.start();
      } catch (_) {
        // Αγνόηση διπλής εκκίνησης
      }
    }
  }

  function stopVoiceCommands() {
    voiceNavWanted = false;
    updateMicUi();
    if (recognition && recognitionActive) {
      try {
        recognition.stop();
      } catch (_) {
        // Αγνόηση
      }
    }
    recognitionActive = false;
  }

  function normalizeGreek(str) {
    return (str || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();
  }

  function clearSrFocus() {
    if (focusedEl) {
      focusedEl.classList.remove('sr-focused');
      focusedEl = null;
    }
  }

  /** Επιστρέφει αναλυτική πρόταση για κάθε γράφημα όταν τη ζητήσει ο χρήστης. */
  function getChartAnalysisText(chartEl) {
    if (!chartEl) return '';

    if (chartEl.classList.contains('patient-mini-chart')) {
      const card = chartEl.closest('.patient-card');
      const name = card?.querySelector('.patient-name')?.textContent?.trim() || 'τον πελάτη';
      const status = card?.querySelector('.patient-status')?.textContent?.trim() || '';
      const delta = chartEl.querySelector('.patient-mini-chart-head strong')?.textContent?.trim() || '';
      const goal = card?.querySelectorAll('.patient-detail-row strong')?.[1]?.textContent?.trim() || '';
      return `Αναλυτικά για ${name}: Τις τελευταίες 4 εβδομάδες σημειώνει άνοδο ${delta}, φτάνοντας στο ${status}. Στόχος εβδομάδας: ${goal}.`;
    }

    if (chartEl.id === 'user-progress-card') {
      const range = document.querySelector('.chart-pill[data-user-range].is-selected')?.dataset.userRange || 'week';
      const days = range === 'month' ? localTrainingReport.activity_30d : localTrainingReport.activity_7d;
      const recentMessages = (days || []).reduce((sum, day) => sum + day.messages, 0);
      return `Τοπική πρόοδος ${range === 'month' ? '30 ημερών' : '7 ημερών'}: ${recentMessages} μηνύματα, ${localTrainingReport.xp} πόντοι και ${localTrainingReport.completed} ολοκληρωμένες δραστηριότητες συνολικά.`;
    }

    if (chartEl.id === 'therapist-overview-chart') {
      return `Συνοπτική εικόνα τοπικών δραστηριοτήτων: ${localTrainingReport.messages} μηνύματα, ${localTrainingReport.completed} ολοκληρώσεις και ${localTrainingReport.xp} πόντοι. Τα δεδομένα παραμένουν σε αυτή τη συσκευή.`;
    }

    return '';
  }

  /** Ανοίγει/κλείνει την αναλυτική περιγραφή του γραφήματος (DOM + ARIA Live Output). */
  function toggleChartAnalysis(chartEl, { forceOpen = false } = {}) {
    if (!chartEl) return false;
    const noteEl = chartEl.querySelector('.chart-analysis-note');
    const analysis = getChartAnalysisText(chartEl);
    if (!noteEl || !analysis) return false;

    const shouldOpen = forceOpen ? true : noteEl.hidden;
    noteEl.textContent = analysis;
    noteEl.hidden = !shouldOpen;
    chartEl.setAttribute('aria-expanded', String(shouldOpen));
    if (chartEl.id === 'user-progress-card') {
      document.getElementById('user-chart-analysis-toggle')?.setAttribute('aria-expanded', String(shouldOpen));
    }

    if (shouldOpen) {
      announceToOS(analysis, { force: true });
    } else {
      announceToOS('Έκλεισε η ανάλυση του γραφήματος.');
    }
    return true;
  }

  function analyzeVisibleChart(specificEl = null) {
    if (specificEl) {
      return toggleChartAnalysis(specificEl, { forceOpen: true });
    }
    if (screens.hub?.classList.contains('is-active')) {
      return toggleChartAnalysis(document.getElementById('user-progress-card'), { forceOpen: true });
    }
    if (screens.therapist?.classList.contains('is-active')) {
      const expandedMini = document.querySelector('#screen-therapist .patient-card.is-expanded .patient-mini-chart');
      if (focusedEl?.closest('.patient-card') && expandedMini) {
        return toggleChartAnalysis(expandedMini, { forceOpen: true });
      }
      return toggleChartAnalysis(document.getElementById('therapist-overview-chart'), { forceOpen: true });
    }
    return false;
  }

  /** Συνοπτική περιγραφή της τρέχουσας οθόνης για iOS ζωντανή εκφώνηση / VoiceOver / εκφώνηση κειμένου συσκευής. */
  function describeCurrentView() {
    if (overlays.voice?.classList.contains('is-open')) {
      const subHidden = document.getElementById('voice-subtitles-box')?.classList.contains('is-hidden');
      return `Φωνητική επαφή. Υπότιτλοι ${subHidden ? 'κλειστοί' : 'ανοιχτοί'}. Διαθέσιμες εντολές: υπότιτλοι, σίγαση, κλείσε.`;
    }
    if (overlays.settings?.classList.contains('is-open')) {
      const inProfile = document.getElementById('settings-view-profile')?.classList.contains('is-active');
      if (inProfile) {
        const n = document.getElementById('profile-fullname')?.textContent?.trim() || '';
        const r = document.getElementById('profile-role-pill')?.textContent?.trim() || '';
        return `Προφίλ: ${n}, ${r}. Πες πίσω ή κλείσε.`;
      }
      return 'Ρυθμίσεις. Επιλογές για πληροφορίες χρήστη, προσβασιμότητα και πλοήγηση. Πες κλείσε για επιστροφή.';
    }
    if (screens.auth?.classList.contains('is-active')) {
      return 'Οθόνη σύνδεσης Verbloom. Επίλεξε Απλός Χρήστης ή Λογοθεραπευτής και πες είσοδος.';
    }
    if (screens.quiz?.classList.contains('is-active')) {
      const q = document.querySelector('#screen-quiz .quiz-question')?.textContent?.trim() || '';
      return `αξιολόγηση πλήρους οθόνης, βήμα 2 από 5. ${q} Πες επιλογή α, β, γ ή δ, και μετά συνέχεια.`;
    }
    if (screens.hub?.classList.contains('is-active')) {
      return 'Αρχική οθόνη μικροπαιχνιδιών. Περιλαμβάνει το γράφημα προόδου σου και τα παιχνίδια: Πες το αλλιώς, Υπερασπίσου την Ιδέα σου, και Καθημερινές Συνομιλίες.';
    }
    if (screens.game?.classList.contains('is-active')) return `Παιχνίδι ${document.getElementById('game-title')?.textContent}. ${document.getElementById('game-level-label')?.textContent}. Μίλησε για να απαντήσεις.`;
    if (screens.mgForbidden?.classList.contains('is-active')) {
      return 'Παιχνίδι «Πες το αλλιώς». Περιέγραψε το αντικείμενο με δικά σου λόγια. Πες «πίσω» για επιστροφή.';
    }
    if (screens.mgDefend?.classList.contains('is-active')) {
      return 'μικροπαιχνίδι Υπερασπίσου την Ιδέα σου. Ερώτημα: Θα προτιμούσες να ζεις στην πόλη ή στην εξοχή; Μπορείς να εξηγήσεις γιατί, να δώσεις ένα παράδειγμα ή να πεις ποιο είναι το σημαντικότερο πλεονέκτημα για εσένα. Πες πίσω για επιστροφή.';
    }
    if (screens.mgSimulator?.classList.contains('is-active')) {
      return 'Καθημερινές Συνομιλίες. Εξασκήσου σε συνηθισμένες συνομιλίες στην καφετέρια, τη βιβλιοθήκη, το φαρμακείο ή τον σταθμό. Πες «πίσω» για επιστροφή.';
    }
    if (screens.chat?.classList.contains('is-active')) {
      return 'Απλή συνομιλία Verbloom. Υπάρχουν μηνύματα με κουτάκια επιλογής, πεδίο γραφής και φωνητική επαφή.';
    }
    if (screens.therapist?.classList.contains('is-active')) {
      return `Πίνακας τοπικών δραστηριοτήτων. Έχουν καταγραφεί ${localTrainingReport.messages} μηνύματα, ${localTrainingReport.completed} ολοκληρώσεις και ${localTrainingReport.xp} πόντοι. Μπορείς να αναζητήσεις ή να φιλτράρεις τις δραστηριότητες.`;
    }
    return '';
  }

  function describeElement(el) {
    if (!el) return '';
    if (el.id === 'user-progress-card' || el.id === 'therapist-overview-chart' || el.classList.contains('patient-mini-chart')) {
      return el.getAttribute('aria-label') || 'Γράφημα προόδου.';
    }
    if (el.classList.contains('quiz-option-card')) {
      const badge = el.querySelector('.option-badge')?.textContent?.trim() || '';
      const text = el.querySelector('.option-text')?.textContent?.trim() || '';
      return `Επιλογή ${badge}: ${text}${el.classList.contains('is-selected') ? ' (επιλεγμένη)' : ''}`;
    }
    if (el.classList.contains('choice-box')) {
      const title = el.querySelector('.choice-box-title')?.textContent?.trim() || '';
      const sub = el.querySelector('.choice-box-sub')?.textContent?.trim() || '';
      return `${title}, ${sub}`;
    }
    if (el.classList.contains('patient-summary-btn')) {
      const name = el.querySelector('.patient-name')?.textContent?.trim() || '';
      const status = el.querySelector('.patient-status')?.textContent?.trim() || '';
      return `${name}, πρόοδος ${status}`;
    }
    return el.getAttribute('aria-label') || el.textContent?.replace(/\s+/g, ' ').trim() || '';
  }

  function getNavigableElements() {
    const activeContainer =
      (overlays.voice?.classList.contains('is-open') && overlays.voice) ||
      (overlays.settings?.classList.contains('is-open') &&
        document.querySelector('#overlay-settings .settings-view.is-active')) ||
      document.querySelector('.screen.is-active');

    if (!activeContainer) return [];
    const selector = [
      'h1', 'h2',
      'button:not([disabled])', 'input:not([disabled])', 'label.settings-toggle-row',
      '.quiz-question', '.daily-goal-card', '.chart-card', '.patient-mini-chart',
      '.bot-bubble', '.user-bubble', '.profile-hero-card', '.mg-placeholder-box',
    ].join(', ');

    return Array.from(activeContainer.querySelectorAll(selector)).filter((el) => {
      const style = window.getComputedStyle(el);
      return style.display !== 'none' && style.visibility !== 'hidden' && el.offsetParent !== null;
    });
  }

  function focusAndAnnounce(el) {
    if (!el) return;
    clearSrFocus();
    focusedEl = el;
    focusedEl.classList.add('sr-focused');
    focusedEl.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (typeof el.focus === 'function' && (el.tagName === 'BUTTON' || el.tagName === 'INPUT' || el.hasAttribute('tabindex'))) {
      el.focus({ preventScroll: true });
    }
    announceToOS(describeElement(el));
  }

  /** Φωνητικές εντολές μετακίνησης και ελέγχου εφαρμογής μέσω μικροφώνου. */
  function handleVoiceCommand(rawText) {
    const cmd = normalizeGreek(rawText);
    if (!cmd) return;
    if (a11yCaption) a11yCaption.textContent = `«${rawText}»`;

    const triggerEl = (el) => {
      if (!el) return false;
      el.click();
      return true;
    };

    if (/βοηθεια|τι μπορω να πω|εντολες/.test(cmd)) {
      announceToOS('Εντολές: τι βλέπω, επόμενο, προηγούμενο, πάτα, ανάλυσε το γράφημα, ρυθμίσεις, chatbot, minigames, φωνητική επαφή ή πίσω.');
      return;
    }

    if (/τι βλεπω|που ειμαι|διαβασε οθονη|συνοψη|επαναληψη/.test(cmd)) {
      announceToOS(describeCurrentView());
      return;
    }

    // Ανάλυση γραφήματος κατόπιν αιτήματος
    if (/αναλυ|γραφημα|γραρημα|λεπτομερειες|περισσοτερα|ποσοστα|να δω το γραφημα|δες το γραφημα/.test(cmd)) {
      if (screens.therapist?.classList.contains('is-active')) {
        const activityMatch = [
          { re: /chatbot|συνομιλια/, label: 'συνομιλία' },
          { re: /απαγορευμεν|πες το αλλιως/, label: 'Πες το αλλιώς' },
          { re: /επιχειρημα|ιδεα/, label: 'Επιχείρημα' },
          { re: /simulator|πολη/, label: 'Προσομοιωτής' },
        ].find((item) => item.re.test(cmd));
        if (activityMatch) {
          const card = Array.from(document.querySelectorAll('#screen-therapist .patient-card'))
            .find((item) => item.querySelector('.patient-name')?.textContent === activityMatch.label);
          if (card) {
            card.classList.add('is-expanded');
            announceToOS(`${activityMatch.label}: ${card.querySelector('.patient-focus')?.textContent || 'χωρίς δεδομένα ακόμα'}.`);
            return;
          }
        }
      }
      if (!analyzeVisibleChart()) {
        announceToOS('Δεν υπάρχει γράφημα σε αυτή την οθόνη.');
      }
      return;
    }

    if (/μηνα|μηνιαι/.test(cmd) && screens.hub?.classList.contains('is-active')) {
      triggerEl(document.querySelector('.chart-pill[data-user-range="month"]'));
      announceToOS('Μηνιαία προβολή γραφήματος. Πες ανάλυσε το γράφημα για λεπτομέρειες.');
      return;
    }
    if (/εβδομαδ/.test(cmd) && screens.hub?.classList.contains('is-active')) {
      triggerEl(document.querySelector('.chart-pill[data-user-range="week"]'));
      announceToOS('Εβδομαδιαία προβολή γραφήματος. Πες ανάλυσε το γράφημα για λεπτομέρειες.');
      return;
    }

    // Βηματική πλοήγηση
    if (/επομενο|κατω/.test(cmd)) {
      const items = getNavigableElements();
      if (!items.length) return;
      const idx = focusedEl ? items.indexOf(focusedEl) : -1;
      focusAndAnnounce(items[(idx + 1) % items.length]);
      return;
    }
    if (/προηγουμενο|πανω/.test(cmd)) {
      const items = getNavigableElements();
      if (!items.length) return;
      const idx = focusedEl ? items.indexOf(focusedEl) : 0;
      focusAndAnnounce(items[(idx - 1 + items.length) % items.length]);
      return;
    }
    if (/^(πατα|επιλογη|ενεργοποιηση|ναι|ανοιξε)$/.test(cmd) && focusedEl) {
      focusedEl.click();
      return;
    }

    if (/σταματα φωνητικ|κλεισε φωνητικ|απενεργοποιησε φωνητικ/.test(cmd)) {
      setBlindMode(false);
      return;
    }

    if (/κλεισε|πισω|επιστροφη|ακυρο/.test(cmd)) {
      if (overlays.voice?.classList.contains('is-open')) {
        triggerEl(document.getElementById('btn-close-voice'));
        return;
      }
      if (overlays.settings?.classList.contains('is-open')) {
        const inProfile = document.getElementById('settings-view-profile')?.classList.contains('is-active');
        triggerEl(document.getElementById(inProfile ? 'btn-back-to-settings' : 'btn-close-settings'));
        return;
      }
      if (screens.chat?.classList.contains('is-active')) {
        triggerEl(document.getElementById('btn-chat-back'));
        return;
      }
      if (screens.mgForbidden?.classList.contains('is-active') ||
          screens.mgDefend?.classList.contains('is-active') ||
          screens.mgSimulator?.classList.contains('is-active')) {
        showScreen('hub');
        return;
      }
      if (screens.quiz?.classList.contains('is-active')) {
        triggerEl(document.getElementById('btn-quiz-back'));
        return;
      }
    }

    // Σύνδεση
    if (/απλος χρηστης|χρηστης/.test(cmd) && screens.auth?.classList.contains('is-active')) {
      triggerEl(document.querySelector('.role-card[data-role="user"]'));
      announceToOS('Επιλέχθηκε Απλός Χρήστης.');
      return;
    }
    if (/λογοθεραπευτ|θεραπευτ/.test(cmd) && screens.auth?.classList.contains('is-active')) {
      triggerEl(document.querySelector('.role-card[data-role="therapist"]'));
      announceToOS('Επιλέχθηκε Λογοθεραπευτής.');
      return;
    }
    if (/google|γκουγκλ/.test(cmd) && screens.auth?.classList.contains('is-active')) {
      triggerEl(document.getElementById('btn-auth-google'));
      return;
    }
    if (/apple|απλ/.test(cmd) && screens.auth?.classList.contains('is-active')) {
      triggerEl(document.getElementById('btn-auth-apple'));
      return;
    }
    if (/εισοδος|μπες|ξεκινα|συνδεση/.test(cmd) && screens.auth?.classList.contains('is-active')) {
      triggerEl(document.getElementById('btn-auth-submit'));
      return;
    }

    // αξιολόγηση
    if (screens.quiz?.classList.contains('is-active')) {
      const quizCards = document.querySelectorAll('#screen-quiz .quiz-option-card');
      const map = [
        { re: /επιλογη α|πρωτη|\bαλφα\b|\bα\b/, idx: 0, label: 'Α' },
        { re: /επιλογη β|δευτερη|\bβητα\b|\bβ\b/, idx: 1, label: 'Β' },
        { re: /επιλογη γ|τριτη|\bγαμμα\b|\bγ\b/, idx: 2, label: 'Γ' },
        { re: /επιλογη δ|τεταρτη|\bδελτα\b|\bδ\b/, idx: 3, label: 'Δ' },
      ];
      const hit = map.find((m) => m.re.test(cmd));
      if (hit && quizCards[hit.idx]) {
        triggerEl(quizCards[hit.idx]);
        announceToOS(`Επιλέχθηκε το ${hit.label}. Πες συνέχεια για ολοκλήρωση.`);
        return;
      }
      if (/ολοκληρωσ|τελος|συνεχεια|επομενο βημα/.test(cmd)) {
        triggerEl(document.getElementById('btn-quiz-finish'));
        return;
      }
    }

    // Οθόνες & Overlays
    if (/ρυθμισ/.test(cmd)) { openOverlay('settings'); return; }
    if (/πληροφοριες χρηστη|προφιλ/.test(cmd)) {
      if (!overlays.settings?.classList.contains('is-open')) openOverlay('settings');
      setTimeout(() => showSettingsSubView('profile'), 40);
      return;
    }
    if (/αποσυνδεσ|εξοδος|αλλαγη λογαριασμ/.test(cmd)) { showScreen('auth'); return; }
    if (/chatbot|τσατ|συνομιλια|διαλογο/.test(cmd)) { showScreen('chat'); return; }
    if (/minigame|παιχνιδια|αρχικη/.test(cmd)) { showScreen('hub'); return; }
    if (/φωνητικη επαφη|ανοιξε μικροφωνο|μιλα/.test(cmd)) { openOverlay('voice'); return; }

    if (overlays.voice?.classList.contains('is-open')) {
      if (/υποτιτλ/.test(cmd)) { triggerEl(document.getElementById('btn-toggle-subtitles')); return; }
      if (/σιγασ/.test(cmd)) { triggerEl(document.getElementById('btn-voice-mute')); return; }
    }

    if (/απαγορευμεν|πες το αλλιως/.test(cmd)) { document.querySelector('[data-game-id="forbidden"]')?.click(); return; }
    if (/υπερασπισ|ιδεα σου/.test(cmd)) { document.querySelector('[data-game-id="defend"]')?.click(); return; }
    if (/simulator|εικονικη πολη|καθημεριν/.test(cmd)) { document.querySelector('[data-game-id="daily"]')?.click(); return; }

    if (screens.chat?.classList.contains('is-active')) {
      const box = Array.from(document.querySelectorAll('#screen-chat .choice-box, #screen-chat .choice-pill-box')).find((b) => {
        const title = normalizeGreek(b.querySelector('.choice-box-title, .pill-box-text')?.textContent || '');
        return title.split(' ').some((w) => w.length > 4 && cmd.includes(w));
      });
      if (box) {
        triggerEl(box);
        announceToOS(`Επιλέχθηκε: ${box.querySelector('.choice-box-title, .pill-box-text')?.textContent?.trim()}.`);
        return;
      }
    }

    if (screens.therapist?.classList.contains('is-active')) {
      const clientMap = [
        { re: /chatbot|συνομιλια/, name: 'συνομιλία' },
        { re: /απαγορευμεν|πες το αλλιως/, name: 'Πες το αλλιώς' },
        { re: /επιχειρημα|ιδεα/, name: 'Επιχείρημα' },
        { re: /simulator|πολη/, name: 'Προσομοιωτής' },
      ];
      const hit = clientMap.find((c) => c.re.test(cmd));
      if (hit) {
        const cards = Array.from(document.querySelectorAll('#screen-therapist .patient-card'));
        const card = cards.find((item) => item.querySelector('.patient-name')?.textContent === hit.name);
        if (card) {
          cards.forEach((c) => c.classList.remove('is-expanded'));
          card.classList.add('is-expanded');
          const status = card.querySelector('.patient-status')?.textContent?.trim() || '';
          announceToOS(`Άνοιξε η καρτέλα ${hit.name}, ${status}.`);
          return;
        }
      }
    }

    announceToOS(`Άκουσα «${rawText}». Πες βοήθεια για τις διαθέσιμες εντολές.`);
  }

  function setBlindMode(enabled, { announce = true } = {}) {
    blindMode = Boolean(enabled);
    localStorage.setItem(STORAGE_BLIND_KEY, String(blindMode));
    document.body.classList.toggle('blind-mode-on', blindMode);
    a11yBar?.setAttribute('aria-hidden', String(!blindMode));

    if (authA11yBtn) {
      authA11yBtn.classList.toggle('is-enabled', blindMode);
      authA11yBtn.setAttribute('aria-pressed', String(blindMode));
    }
    if (authA11yPill) {
      authA11yPill.textContent = blindMode ? 'Ενεργή' : 'Ανενεργή';
    }
    if (blindSwitch) {
      blindSwitch.checked = blindMode;
    }

    if (blindMode) {
      if (SpeechRec && announce) startVoiceCommands();
      if (announce) {
        announceToOS(`Φωνητική πλοήγηση ενεργή για ζωντανή εκφώνηση και VoiceOver. ${describeCurrentView()}`, { force: true });
      }
    } else {
      stopVoiceCommands();
      clearSrFocus();
      if (announce) {
        announceToOS('Η φωνητική πλοήγηση απενεργοποιήθηκε.', { force: true });
      }
    }
  }

  // Πάτημα ή Enter σε γράφημα (εκτός από τα κουμπιά Εβδ./Μήνας) -> ανοίγει/κλείνει ανάλυση για ζωντανή εκφώνηση / VoiceOver
  document.querySelectorAll('#therapist-overview-chart, .patient-mini-chart').forEach((chartEl) => {
    chartEl.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      toggleChartAnalysis(chartEl);
    });
    chartEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleChartAnalysis(chartEl);
      }
    });
  });
  document.getElementById('user-chart-analysis-toggle')?.addEventListener('click', (event) => {
    const chart = document.getElementById('user-progress-card');
    const isOpen = toggleChartAnalysis(chart);
    if (isOpen) event.currentTarget.setAttribute('aria-expanded', String(!document.getElementById('user-chart-analysis').hidden));
  });

  // Πλοήγηση με πληκτρολόγιο (Tab / Βέλη / Escape / Alt+R)
  document.addEventListener('keydown', (e) => {
    if (!blindMode) return;

    if (e.altKey && e.key.toLowerCase() === 'r') {
      e.preventDefault();
      announceToOS(describeCurrentView());
      return;
    }

    if (e.key === 'Escape') {
      if (overlays.voice?.classList.contains('is-open') || overlays.settings?.classList.contains('is-open')) {
        e.preventDefault();
        closeOverlays();
        const activeScreen = Object.entries(screens).find(([, el]) => el?.classList.contains('is-active'))?.[0] || 'chat';
        syncNavigation(activeScreen);
        announceToOS(`Έκλεισε. ${describeCurrentView()}`);
      }
      return;
    }

    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = getNavigableElements();
      if (!items.length) return;
      e.preventDefault();
      const currentIdx = focusedEl ? items.indexOf(focusedEl) : -1;
      const nextIdx = e.key === 'ArrowDown'
        ? (currentIdx + 1) % items.length
        : (currentIdx - 1 + items.length) % items.length;
      focusAndAnnounce(items[nextIdx]);
    }
  });

  // Κουμπιά ελέγχου Φωνητικής Πλοήγησης & Μικροφώνου
  authA11yBtn?.addEventListener('click', () => setBlindMode(!blindMode));
  blindSwitch?.addEventListener('change', (e) => setBlindMode(e.target.checked));
  a11yMicBtn?.addEventListener('click', () => {
    if (!SpeechRec) {
      announceToOS('Ο browser δεν υποστηρίζει αναγνώριση φωνητικών εντολών.', { force: true });
      return;
    }
    if (voiceNavWanted) {
      stopVoiceCommands();
      announceToOS('Το μικρόφωνο φωνητικών εντολών σταμάτησε.');
    } else {
      startVoiceCommands();
      announceToOS('Ακούω φωνητικές εντολές.');
    }
  });
  document.getElementById('btn-a11y-read-now')?.addEventListener('click', () => announceToOS(describeCurrentView()));
  document.getElementById('btn-settings-read-screen')?.addEventListener('click', () => announceToOS(describeCurrentView()));

  /** Εμφανίζει μία βασική οθόνη και κλείνει τα overlays. */
  function showScreen(name) {
    Object.entries(screens).forEach(([key, el]) => {
      el?.classList.toggle('is-active', key === name);
    });
    closeOverlays({ restoreFocus: false });
    clearSrFocus();
    syncNavigation(name);
    if (PRACTICE_SCREENS.has(name)) lastPracticeInteraction = Date.now();
    lastPracticeTick = Date.now();
    renderDailyGoalProgress();
    if (blindMode) {
      setTimeout(() => announceToOS(describeCurrentView()), 80);
    }
  }

  /** Ανοίγει ένα overlay (voice | settings). */
  function openOverlay(name) {
    if (name === 'voice' && !activeChatTopic) {
      if (!screens.chat.classList.contains('is-active')) showScreen('chat');
      announceToOS('Διάλεξε πρώτα μία κατηγορία συνομιλίας.');
      return;
    }
    if (name === 'voice' && !screens.chat.classList.contains('is-active')) {
      Object.entries(screens).forEach(([key, el]) => el?.classList.toggle('is-active', key === 'chat'));
    }
    overlayReturnFocus = document.activeElement;
    if (name === 'settings') {
      showSettingsSubView('main', { silent: true });
    }
    Object.entries(overlays).forEach(([key, el]) => {
      const open = key === name;
      el?.classList.toggle('is-open', open);
      el?.setAttribute('aria-hidden', String(!open));
      if (el) { el.inert = !open; if (key === 'rules') el.hidden = !open; }
    });
    Object.values(screens).forEach((screen) => { if (screen) screen.inert = true; });
    if (userTabBar) userTabBar.inert = true;
    requestAnimationFrame(() => {
      const activeOverlay = overlays[name];
      if (name === 'rules') {
        activeOverlay?.querySelector('[role="dialog"]')?.focus();
        return;
      }
      activeOverlay?.querySelector('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]')?.focus();
    });
    clearSrFocus();
    syncNavigation(name);
    if (blindMode) {
      setTimeout(() => announceToOS(describeCurrentView()), 80);
    }
  }

  function closeOverlays({ restoreFocus = true } = {}) {
    Object.values(overlays).forEach((el) => {
      el?.classList.remove('is-open');
      el?.setAttribute('aria-hidden', 'true');
      if (el) { el.inert = true; if (el === overlays.rules) el.hidden = true; }
    });
    Object.values(screens).forEach((screen) => {
      if (!screen) return;
      const active = screen.classList.contains('is-active');
      screen.inert = !active;
      screen.setAttribute('aria-hidden', String(!active));
    });
    const currentScreenName = Object.entries(screens).find(([, screen]) => screen?.classList.contains('is-active'))?.[0];
    if (currentScreenName) syncNavigation(currentScreenName);
    if (userTabBar) userTabBar.inert = userTabBar.hidden;
    const returnTarget = overlayReturnFocus;
    overlayReturnFocus = null;
    clearSrFocus();
    if (restoreFocus && returnTarget?.isConnected && !returnTarget.disabled) requestAnimationFrame(() => returnTarget.focus());
  }

  document.addEventListener('keydown', (event) => {
    const activeOverlay = Object.values(overlays).find((overlay) => overlay?.classList.contains('is-open'));
    if (!activeOverlay) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      closeOverlays();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusables = Array.from(activeOverlay.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
      .filter((element) => !element.closest('[hidden], [inert], [aria-hidden="true"]') && element.getClientRects().length > 0);
    if (!focusables.length) { event.preventDefault(); return; }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || !activeOverlay.contains(document.activeElement))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !activeOverlay.contains(document.activeElement))) {
      event.preventDefault(); first.focus();
    }
  }, true);

  function syncNavigation(activeKey) {
    syncUserTabBar(activeKey);
  }

  /** Εμφανίζει την εσωτερική iOS Tab Bar μόνο στις κύριες οθόνες του απλού χρήστη. */
  function syncUserTabBar(activeKey) {
    if (!userTabBar) return;
    const onUserMainFlow =
      screens.hub?.classList.contains('is-active') ||
      screens.chat?.classList.contains('is-active');
    const inSettingsOverUserFlow =
      ['settings', 'profile'].includes(activeKey) && onUserMainFlow;
    const shouldShow =
      activeKey === 'hub' || activeKey === 'chat' || inSettingsOverUserFlow;

    userTabBar.hidden = !shouldShow;
    userTabButtons.forEach((btn) => {
      const isActive = btn.dataset.userTab === activeKey;
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-current', isActive ? 'page' : 'false');
    });
  }

  /** Εναλλαγή μέσα στις Ρυθμίσεις (κύρια λίστα <-> Πληροφορίες Χρήστη). */
  function showSettingsSubView(viewName, { silent = false } = {}) {
    const mainView = document.getElementById('settings-view-main');
    const profileView = document.getElementById('settings-view-profile');
    const isProfile = viewName === 'profile';

    mainView?.classList.toggle('is-active', !isProfile);
    mainView?.setAttribute('aria-hidden', String(isProfile));
    if (mainView) mainView.inert = isProfile;
    profileView?.classList.toggle('is-active', isProfile);
    profileView?.setAttribute('aria-hidden', String(!isProfile));
    if (profileView) profileView.inert = !isProfile;
    if (!silent) requestAnimationFrame(() => (isProfile ? profileView : mainView)?.querySelector('button:not([disabled])')?.focus());
    syncNavigation(isProfile ? 'profile' : 'settings');
    clearSrFocus();
    if (!silent && blindMode) {
      setTimeout(() => announceToOS(describeCurrentView()), 60);
    }
  }

  /** Συγχρονίζει οπτικά τα στοιχεία χρήστη στις Ρυθμίσεις ανάλογα με τον επιλεγμένο ρόλο. */
  function syncProfileRoleDisplay() {
    const isTherapist = selectedRole === 'therapist';
    const isClinicAdmin = localProfile.account_role === 'org_admin';
    const roleLabel = isClinicAdmin ? 'Κέντρο λογοθεραπείας' : (isTherapist ? 'Λογοθεραπευτής' : 'Απλός Χρήστης');
    const loginName = localProfile.login_name || '';
    const name = localProfile.display_name || loginName || 'Χρήστης';
    const fullName = name;
    const initials = name.split(/\s+/).map((part) => part[0] || '').join('').slice(0, 2).toLocaleUpperCase('el-GR');

    const preview = document.getElementById('settings-user-preview');
    const avatar = document.getElementById('profile-avatar-initials');
    const nameEl = document.getElementById('profile-fullname');
    const pillEl = document.getElementById('profile-role-pill');
    const roleTextEl = document.getElementById('profile-role-text');
    const emailEl = document.getElementById('profile-email');
    const progressGroup = document.getElementById('profile-progress-group');
    const trainingGroup = document.getElementById('settings-training-group');
    const userNavigation = document.getElementById('settings-user-nav');
    const professionalNavigation = document.getElementById('settings-professional-nav');
    const subscriptionGroup = document.getElementById('settings-subscription-group');
    const therapistScreen = document.getElementById('screen-therapist');

    if (preview) preview.textContent = `${fullName} · ${roleLabel}`;
    if (avatar) avatar.textContent = initials;
    if (nameEl) nameEl.textContent = fullName;
    if (pillEl) pillEl.textContent = roleLabel;
    if (roleTextEl) roleTextEl.textContent = roleLabel;
    if (emailEl) emailEl.textContent = loginName;
    if (progressGroup) progressGroup.style.display = isTherapist || isClinicAdmin ? 'none' : '';
    if (trainingGroup) trainingGroup.style.display = isTherapist || isClinicAdmin ? 'none' : '';
    if (userNavigation) userNavigation.hidden = isTherapist || isClinicAdmin;
    if (professionalNavigation) professionalNavigation.hidden = !(isTherapist || isClinicAdmin);
    if (subscriptionGroup) subscriptionGroup.hidden = isTherapist || isClinicAdmin;
    if (therapistScreen) therapistScreen.setAttribute('aria-label', isClinicAdmin ? 'Πίνακας κέντρου λογοθεραπείας' : 'Πίνακας Λογοθεραπευτή');
    const greeting = document.querySelector('#screen-hub .hub-kicker');
    if (greeting) greeting.textContent = `Καλησπέρα, ${name}`;
    document.querySelectorAll('.role-card').forEach((card) => {
      const selected = card.dataset.role === selectedRole;
      card.classList.toggle('is-selected', selected);
      card.setAttribute('aria-pressed', String(selected));
    });
  }

  const authForm = document.getElementById('auth-form');
  const authName = document.getElementById('auth-login-name');
  const authPassword = document.getElementById('auth-password');
  const passwordVisibilityToggle = document.getElementById('btn-toggle-password');
  passwordVisibilityToggle?.addEventListener('click', () => {
    const isVisible = authPassword.type === 'password';
    authPassword.type = isVisible ? 'text' : 'password';
    passwordVisibilityToggle.setAttribute('aria-pressed', String(isVisible));
    passwordVisibilityToggle.classList.toggle('is-visible', isVisible);
    const label = isVisible ? 'Απόκρυψη κωδικού πρόσβασης' : 'Εμφάνιση κωδικού πρόσβασης';
    passwordVisibilityToggle.setAttribute('aria-label', label);
    passwordVisibilityToggle.title = label;
  });

  const authDisplayName = document.getElementById('auth-display-name');
  const authStatus = document.getElementById('auth-status');
  const authSubmit = document.getElementById('btn-auth-submit');

  function setAuthMode(mode) {
    authMode = mode === 'register' ? 'register' : 'login';
    const registering = authMode === 'register';
    const nameGroup = document.getElementById('auth-display-name-group');
    const roleSelector = document.querySelector('#screen-auth .role-selector');
    const subtitle = document.querySelector('#screen-auth .app-subtitle');
    if (nameGroup) {
      nameGroup.hidden = !registering;
      nameGroup.style.display = registering ? '' : 'none';
    }
    if (roleSelector) {
      roleSelector.hidden = !registering;
      roleSelector.style.display = registering ? '' : 'none';
    }
    if (authPassword) {
      authPassword.autocomplete = registering ? 'new-password' : 'current-password';
      authPassword.minLength = registering ? 12 : 1;
    }
    document.querySelectorAll('#screen-auth [data-auth-tab]').forEach((tab) => {
      const selected = tab.dataset.authTab === authMode;
      tab.classList.toggle('is-selected', selected);
      tab.setAttribute('aria-pressed', String(selected));
      tab.tabIndex = 0;
    });
    if (subtitle) subtitle.textContent = registering ? 'Δημιουργία λογαριασμού.' : 'Σύνδεση.';
    if (authSubmit) authSubmit.querySelector('span').textContent = registering ? 'Δημιουργία λογαριασμού' : 'Είσοδος & Εκκίνηση';
    if (authStatus) { authStatus.hidden = true; authStatus.textContent = ''; }
  }

  async function accountRequest(path, { method = 'GET', body, token = authToken } = {}) {
    const headers = {};
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    const response = await fetch(path, {
      method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `Σφάλμα ${response.status}`);
    return data;
  }

  function renderSubscription(subscription) {
    currentSubscription = subscription;
    const planName = document.getElementById('subscription-plan-name');
    const planDetail = document.getElementById('subscription-plan-detail');
    const profileSubscription = document.getElementById('profile-subscription');
    const statusPill = document.getElementById('subscription-status-pill');
    const upgradeButton = document.getElementById('btn-subscription-upgrade');
    const freeButton = document.getElementById('btn-subscription-free');
    const paymentButton = document.getElementById('btn-subscription-payment');
    const sponsored = ['therapist_sponsored', 'clinic_sponsored'].includes(subscription.entitlement_source);
    const isPremium = subscription.plan_code === 'premium';
    const amount = Number(subscription.amount_minor || 0) / 100;
    const grammarCard = document.querySelector('[data-game-id="grammar"]');
    if (grammarCard) grammarCard.hidden = !isPremium;

    if (planName) planName.textContent = isPremium ? 'Προνομιακός' : 'Δωρεάν';
    if (profileSubscription) {
      profileSubscription.textContent = sponsored
      ? `Προνομιακός · μέσω ${subscription.sponsor_name || 'συνεργάτη'}`
      : (localProfile.account_role === 'org_admin' ? 'Κέντρο · συλλογική άδεια' : (localProfile.account_role === 'therapist' ? 'Λογοθεραπευτής' : (isPremium ? 'Προνομιακός' : 'Δωρεάν')));
    }
    if (planDetail) {
      if (sponsored) planDetail.textContent = `Καλύπτεται από ${subscription.sponsor_name || 'τον επαγγελματία σου'}`;
      else if (isPremium) planDetail.textContent = `${amount.toFixed(2).replace('.', ',')} € / μήνα${subscription.tax_included ? ' (με ΦΠΑ)' : ' + ΦΠΑ'}`;
      else planDetail.textContent = 'Δωρεάν πλάνο · 0 €';
    }
    if (statusPill) {
      statusPill.textContent = subscription.status === 'active' ? 'Ενεργή' : subscription.status;
      statusPill.dataset.state = subscription.status === 'active' ? 'active' : 'other';
    }
    if (upgradeButton) upgradeButton.hidden = isPremium || sponsored || !subscription.can_change_plan;
    if (freeButton) freeButton.hidden = !isPremium || sponsored || !subscription.can_change_plan;
    if (paymentButton) paymentButton.hidden = sponsored;
  }

  async function refreshSubscription() {
    if (!authToken) return;
    try {
      const subscription = await accountRequest('/api/me/subscription');
      renderSubscription(subscription);
    } catch (error) {
      const feedback = document.getElementById('subscription-feedback');
      if (feedback) {
        feedback.textContent = `Δεν ήταν δυνατή η φόρτωση της συνδρομής: ${error.message}`;
        feedback.hidden = false;
      }
    }
  }

  const subscriptionFeedback = (message, isError = false) => {
    const feedback = document.getElementById('subscription-feedback');
    if (!feedback) return;
    feedback.textContent = message;
    feedback.dataset.state = isError ? 'error' : 'ok';
    feedback.hidden = !message;
  };

  function authMessage(message, isError = true) {
    if (!authStatus) return;
    authStatus.textContent = message;
    authStatus.dataset.state = isError ? 'error' : 'ok';
    authStatus.hidden = !message;
  }

  async function handleAuthEntry(event) {
    event?.preventDefault();
    if (authBusy || !authForm?.reportValidity()) return;
    authBusy = true;
    authSubmit.disabled = true;
    const registering = authMode === 'register';
    authMessage(registering ? 'Δημιουργία λογαριασμού…' : 'Σύνδεση…', false);
    try {
      const login_name = authName.value.trim();
      const password = authPassword.value;
      const requestedRole = selectedRole === 'therapist' ? 'therapist' : 'learner';
      const session = registering
        ? await accountRequest('/api/auth/register', {
          method: 'POST', body: { login_name, password, display_name: authDisplayName.value.trim() || null, role: requestedRole },
        })
        : await accountRequest('/api/auth/login', { method: 'POST', body: { login_name, password } });
      authToken = session.access_token;
      const profile = await accountRequest('/api/me');
      const roles = profile.roles || [];
      if (registering && !roles.includes(requestedRole)) {
        await accountRequest('/api/auth/logout', { method: 'POST' });
        authToken = null;
        throw new Error(requestedRole === 'therapist' ? 'Ο λογαριασμός δεν έχει ρόλο λογοθεραπευτή.' : 'Ο λογαριασμός δεν έχει ρόλο απλού χρήστη.');
      }
      const accountRole = registering
        ? requestedRole
        : (roles.includes('org_admin') ? 'org_admin' : (roles.includes('therapist') ? 'therapist' : (roles.includes('learner') ? 'learner' : null)));
      if (!accountRole) throw new Error('Ο λογαριασμός δεν έχει διαθέσιμο ρόλο εφαρμογής.');
      const onboardingKey = `noema_onboarded_${profile.id}`;
      const onboarded = !registering || localStorage.getItem(onboardingKey) === 'true';
      if (onboarded) localStorage.setItem(onboardingKey, 'true');
      localProfile = {
        id: profile.id, login_name: profile.login_name, display_name: profile.display_name,
        role: accountRole === 'learner' ? 'user' : 'therapist',
        account_role: accountRole,
        onboarded,
        member_since: profile.created_at,
      };
      localStorage.setItem('noema_local_profile', JSON.stringify(localProfile));
      selectedRole = localProfile.role;
      syncProfileRoleDisplay();
      await refreshSubscription();
      await loadGameProgress();
      if (['therapist', 'org_admin'].includes(accountRole)) {
        await loadTherapistGameAssignments();
      } else {
        await loadClientGameAssignments();
      }
      authPassword.value = '';
      showScreen(selectedRole === 'therapist' ? 'therapist' : (localProfile.onboarded ? 'hub' : 'quiz'));
    } catch (error) {
      if (authToken) {
        try { await accountRequest('/api/auth/logout', { method: 'POST' }); } catch (_) {}
        authToken = null;
      }
      authMessage(error.message || 'Η σύνδεση απέτυχε. Έλεγξε τα στοιχεία σου.');
    } finally {
      authBusy = false;
      authSubmit.disabled = false;
    }
  }

  authForm?.addEventListener('submit', handleAuthEntry);

  // --- Εσωτερική iOS Tab Bar απλού χρήστη ---
  userTabButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.userTab;
      if (tab === 'settings') {
        openOverlay('settings');
      } else if (tab === 'profile') {
        openOverlay('settings');
        showSettingsSubView('profile');
      } else if (tab) {
        showScreen(tab);
      }
    });
  });

  // --- Οριζόντιο Slide / Swipe ανάμεσα σε μικροπαιχνίδια (hub) <-> συνομιλία (chat) ---
  let swipeStartX = 0;
  let swipeStartY = 0;
  let swipeTracking = false;

  screenViewport?.addEventListener('pointerdown', (e) => {
    const anyOverlayOpen =
      overlays.voice?.classList.contains('is-open') ||
      overlays.settings?.classList.contains('is-open');
    const canSwipe =
      !anyOverlayOpen &&
      (screens.hub?.classList.contains('is-active') || screens.chat?.classList.contains('is-active'));

    if (!canSwipe || e.target.closest('input, textarea')) {
      swipeTracking = false;
      return;
    }
    swipeTracking = true;
    swipeStartX = e.clientX;
    swipeStartY = e.clientY;
  });

  screenViewport?.addEventListener('pointerup', (e) => {
    if (!swipeTracking) return;
    swipeTracking = false;

    const dx = e.clientX - swipeStartX;
    const dy = e.clientY - swipeStartY;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;

    if (screens.hub?.classList.contains('is-active') && dx < 0) {
      showScreen('chat');
    } else if (screens.chat?.classList.contains('is-active') && dx > 0) {
      showScreen('hub');
    }
  });

  screenViewport?.addEventListener('pointercancel', () => {
    swipeTracking = false;
  });

  // --- Επιλογή Ρόλου στη Σύνδεση ---
  document.querySelectorAll('.role-card').forEach((card) => {
    card.addEventListener('click', () => {
      document.querySelectorAll('.role-card').forEach((c) => {
        c.classList.remove('is-selected');
        c.setAttribute('aria-pressed', 'false');
      });
      card.classList.add('is-selected');
      card.setAttribute('aria-pressed', 'true');
      selectedRole = card.dataset.role || 'user';
      syncProfileRoleDisplay();
    });
  });


  const authSubtitle = document.querySelector('#screen-auth .app-subtitle');
  if (authSubtitle) authSubtitle.textContent = 'Σύνδεση.';
  document.querySelector('.auth-divider')?.setAttribute('hidden', '');
  document.querySelector('.social-auth-row')?.setAttribute('hidden', '');
  document.querySelectorAll('#screen-auth [data-auth-tab]').forEach((tab) => {
    tab.addEventListener('click', () => setAuthMode(tab.dataset.authTab));
  });
  setAuthMode('login');

  const onboardingQuestions = [
    { prompt: 'Σε ποια δραστηριότητα θα ήθελες περισσότερη εξάσκηση;', key: 'practice_focus', options: [
      ['Λέξεις', 'Να βρίσκω λέξεις και να περιγράφω κάτι'], ['Προτάσεις', 'Να φτιάχνω ολοκληρωμένες προτάσεις'], ['Αφήγηση', 'Να αφηγούμαι γεγονότα με σειρά'], ['Συνομιλία', 'Να επικοινωνώ σε καθημερινές περιστάσεις'],
    ] },
    { prompt: 'Πόσο απαιτητικές θέλεις να είναι οι πρώτες ασκήσεις;', key: 'challenge', options: [
      ['gentle', 'Ήπιες, με περισσότερη καθοδήγηση'], ['balanced', 'Ισορροπημένες'], ['advanced', 'Πιο απαιτητικές, με αιτιολόγηση και παραδείγματα'],
    ] },
    { prompt: 'Τι σε βοηθά όταν δυσκολεύεσαι να απαντήσεις;', key: 'support_style', options: [
      ['example', 'Ένα σύντομο παράδειγμα'], ['time', 'Περισσότερος χρόνος και ήρεμη ενθάρρυνση'], ['rephrase', 'Μια μικρή επαναδιατύπωση του ζητούμενου'],
    ] },
  ];
  let onboardingStep = 0;
  const onboardingAnswers = [];
  function renderOnboardingQuestion() {
    const question = onboardingQuestions[onboardingStep];
    const title = document.getElementById('quiz-question');
    const options = document.getElementById('quiz-options');
    const progress = document.getElementById('quiz-progress');
    const fill = document.getElementById('quiz-progress-fill');
    const stepLabel = document.getElementById('quiz-step-label');
    const next = document.getElementById('btn-quiz-finish');
    const hint = document.getElementById('quiz-hint');
    title.textContent = question.prompt;
    stepLabel.textContent = `Ερώτηση ${onboardingStep + 1} από ${onboardingQuestions.length}`;
    progress.setAttribute('aria-valuenow', String(onboardingStep + 1));
    progress.setAttribute('aria-valuetext', stepLabel.textContent);
    fill.style.width = `${((onboardingStep + 1) / onboardingQuestions.length) * 100}%`;
    options.replaceChildren();
    question.options.forEach(([value, label], index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'quiz-option-card';
      button.setAttribute('aria-pressed', String(onboardingAnswers[onboardingStep]?.value === value));
      if (onboardingAnswers[onboardingStep]?.value === value) button.classList.add('is-selected');
      const badge = document.createElement('span'); badge.className = 'option-badge'; badge.textContent = String.fromCharCode(65 + index);
      const text = document.createElement('span'); text.className = 'option-text'; text.textContent = label;
      button.append(badge, text);
      button.addEventListener('click', () => {
        onboardingAnswers[onboardingStep] = { key: question.key, value, label };
        options.querySelectorAll('.quiz-option-card').forEach((item) => { item.classList.remove('is-selected'); item.setAttribute('aria-pressed', 'false'); });
        button.classList.add('is-selected'); button.setAttribute('aria-pressed', 'true');
        hint.textContent = 'Επιλογή καταχωρίστηκε. Πάτησε «Επόμενη ερώτηση». Μπορείς να την αλλάξεις πριν συνεχίσεις.';
      });
      options.append(button);
    });
    next.querySelector('span').textContent = onboardingStep === onboardingQuestions.length - 1 ? 'Ολοκλήρωση και μετάβαση στα Παιχνίδια' : 'Επόμενη ερώτηση';
    hint.textContent = 'Οι απαντήσεις ρυθμίζουν την εξάσκηση. Δεν αποτελούν αξιολόγηση ή διάγνωση.';
    title.focus();
  }
  document.getElementById('btn-quiz-back')?.addEventListener('click', () => {
    if (onboardingStep > 0) { onboardingStep--; renderOnboardingQuestion(); }
    else showScreen('auth');
  });
  document.getElementById('btn-quiz-finish')?.addEventListener('click', (event) => {
    const hint = document.getElementById('quiz-hint');
    if (!onboardingAnswers[onboardingStep]) { hint.textContent = 'Διάλεξε μία απάντηση για να συνεχίσεις.'; return; }
    if (onboardingStep < onboardingQuestions.length - 1) { onboardingStep++; renderOnboardingQuestion(); return; }
    const profile = Object.fromEntries(onboardingAnswers.map(({ key, value }) => [key, value]));
    localProfile.practice_profile = { ...profile, completed_at: new Date().toISOString() };
    localProfile.onboarded = true;
    trainingSettings.challenge = profile.challenge || 'balanced';
    localStorage.setItem(TRAINING_SETTINGS_KEY, JSON.stringify(trainingSettings));
    localStorage.setItem(`noema_onboarded_${localProfile.id}`, 'true');
    localStorage.setItem('noema_local_profile', JSON.stringify(localProfile));
    renderTrainingSettings();
    event.currentTarget.disabled = true;
    showScreen('hub');
    event.currentTarget.disabled = false;
  });
  renderOnboardingQuestion();

  // --- Μικροπαιχνίδια και συνομιλία με υποχρεωτική θεματική επιλογή ---
  document.getElementById('btn-chat-back')?.addEventListener('click', () => showScreen('hub'));

  // --- Τοπικό AI για chatbot, minigames και quiz ---
  const modeByScreen = {
    'screen-chat': 'companion',
    'screen-mg-forbidden': 'forbidden',
    'screen-mg-defend': 'defend',
    'screen-mg-simulator': 'simulator',
  };
  const localAiSessions = new Map();
  let aiBusy = false;
  const CHAT_TOPICS = {
    rewrite_idea: { title: 'Αναδιατύπωση ιδέας', opening: 'Πες μου την ιδέα που θέλεις να διατυπώσεις πιο καθαρά.' },
    argument: { title: 'Δομή επιχειρήματος', opening: 'Ποια θέση θέλεις να υποστηρίξεις; Θα τη χτίσουμε με λόγο και παράδειγμα.' },
    language_challenge: { title: 'Γλωσσική πρόκληση', opening: 'Ας ξεκινήσουμε με μια σύντομη άσκηση λεξιλογίου ή διατύπωσης.' },
    storytelling: { title: 'Αφήγηση εμπειρίας', opening: 'Διάλεξε ένα μικρό γεγονός και πες μου τι συνέβη πρώτα.' },
  };
  let activeChatTopic = null;
  const simulatorPlaces = {
    '☕ Καφετέρια': { place: 'Καφετέρια', role: 'Barista', mission: 'Παράγγειλε ευγενικά ένα ρόφημα και ζήτησε μια αλλαγή στα υλικά.' },
    '📚 Βιβλιοθήκη': { place: 'Βιβλιοθήκη', role: 'Βιβλιοθηκάριος', mission: 'Ζήτησε ένα βιβλίο και ρώτησε αν μπορείς να παρατείνεις τον δανεισμό.' },
    '🏥 Φαρμακείο': { place: 'Φαρμακείο', role: 'Φαρμακοποιός', mission: 'Ζήτησε βοήθεια για να βρεις ένα προϊόν και ρώτησε πού βρίσκεται.' },
    '🚌 Σταθμός': { place: 'Σταθμός', role: 'Υπάλληλος σταθμού', mission: 'Ζήτησε εισιτήριο για έναν προορισμό και ρώτησε την ώρα αναχώρησης.' },
  };

  async function aiRequest(path, body) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.detail || `Σφάλμα ${response.status}`);
    return data;
  }

  async function correctSpokenTranscript(rawText, context = '', candidateWords = []) {
    const original = String(rawText || '').trim();
    if (!original) return original;
    try {
      const result = await aiRequest('/api/transcribe/correct', {
        raw_text: original,
        context: String(context || '').slice(0, 300),
        candidate_words: candidateWords.slice(0, 18),
      });
      return String(result.corrected_text || original).trim() || original;
    } catch (_) {
      return original;
    }
  }

  function getLocalAiSession(screenId) {
    if (!localAiSessions.has(screenId)) localAiSessions.set(screenId, crypto.randomUUID());
    return localAiSessions.get(screenId);
  }

  function getScreenContext(screen) {
    if (screen.id === 'screen-chat') {
      const topic = CHAT_TOPICS[activeChatTopic];
      return topic ? { chat_topic_id: activeChatTopic, chat_topic: topic.title } : {};
    }
    if (screen.id === 'screen-mg-defend') {
      return {
        topic: screen.querySelector('.defend-question')?.textContent?.trim() || '',
        stance: screen.querySelector('.stance-pill.is-selected')?.textContent?.trim() || 'Δεν έχει επιλεγεί θέση',
      };
    }
    if (screen.id === 'screen-mg-simulator') {
      const selected = screen.querySelector('.city-place-chip.is-selected')?.textContent?.trim() || 'Καφετέρια';
      return Object.values(simulatorPlaces).find((item) => selected.includes(item.place)) || simulatorPlaces['☕ Καφετέρια'];
    }
    return {};
  }

  function drawLocalProgressChart(range = 'week') {
    const daily = range === 'month' ? (localTrainingReport.activity_30d || []) : (localTrainingReport.activity_7d || []);
    const points = range === 'month'
      ? Array.from({ length: 4 }, (_, week) => {
        const weekDays = daily.slice(-28).slice(week * 7, week * 7 + 7);
        return { label: `Εβδ ${week + 1}`, messages: weekDays.reduce((sum, day) => sum + day.messages, 0) };
      })
      : daily.map((day) => ({
        label: new Date(`${day.date}T00:00:00`).toLocaleDateString('el-GR', { weekday: 'short' }),
        messages: day.messages,
      }));
    if (!points.length) return;
    const max = Math.max(...points.map((point) => point.messages), 1);
    const coords = points.map((point, index) => ({
      x: points.length === 1 ? 150 : 16 + (268 * index) / (points.length - 1),
      y: point.messages ? 78 - (point.messages / max) * 60 : 80,
    }));
    const line = coords.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ');
    const area = `${line} L ${coords.at(-1).x} 88 L ${coords[0].x} 88 Z`;
    const lineEl = document.getElementById('user-chart-line');
    const areaEl = document.getElementById('user-chart-area');
    const dotsEl = document.getElementById('user-chart-dots');
    const labelsEl = document.getElementById('user-chart-labels');
    if (lineEl) lineEl.setAttribute('d', line);
    if (areaEl) areaEl.setAttribute('d', area);
    if (dotsEl) dotsEl.innerHTML = coords.map((point, index) =>
      `<circle cx="${point.x}" cy="${point.y}" r="${index === coords.length - 1 ? '4.2' : '3.2'}"${index === coords.length - 1 ? ' class="is-latest"' : ''}/>`
    ).join('');
    if (labelsEl) labelsEl.innerHTML = points.map((point) => `<span>${point.label}</span>`).join('');
    const score = document.getElementById('user-chart-score');
    const delta = document.querySelector('#user-progress-card .chart-delta-pill');
    if (score) score.textContent = `${localTrainingReport.xp} πόντοι`;
    if (delta) delta.textContent = `${points.reduce((sum, point) => sum + point.messages, 0)} μηνύματα · ${range === 'month' ? '30 ημέρες' : '7 ημέρες'}`;
  }

  function updateLocalProgress(report) {
    if (!report) return;
    localTrainingReport = report;
    if (typeof renderGameMeta === 'function') renderGameMeta();
    const chatLevel = document.getElementById('chat-level-badge');
    if (chatLevel) chatLevel.textContent = `Επίπεδο ${report.level}`;
    renderHubXP();
    const goalLabel = document.querySelector('#screen-hub .daily-goal-label');
    const goalValue = document.querySelector('#screen-hub .daily-goal-value');
    if (goalLabel) goalLabel.textContent = `Στόχος ημέρας: ${trainingSettings.dailyGoal} λεπτά`;
    if (goalValue) renderDailyGoalProgress();
    const score = document.getElementById('user-chart-score');
    if (score) score.textContent = `${report.xp} πόντοι`;
    const delta = document.querySelector('#user-progress-card .chart-delta-pill');
    if (delta) delta.textContent = `${report.completed} ολοκληρωμένες ασκήσεις`;
    const skills = document.querySelectorAll('#user-progress-card .skill-chip');
    if (skills.length >= 3) {
      skills[0].innerHTML = `Συνομιλίες <strong>${report.messages}</strong>`;
      skills[1].innerHTML = `Ολοκληρώσεις <strong>${report.completed}</strong>`;
      skills[2].innerHTML = 'Μοντέλο <strong>τοπικής ΤΝ</strong>';
    }
    const profileLevel = document.getElementById('profile-level-xp');
    const profileStreak = document.getElementById('profile-streak');
    const profileMember = document.getElementById('profile-member-since');
    if (profileLevel) profileLevel.textContent = `Επίπεδο ${report.level} · ${report.xp} πόντοι`;
    if (profileStreak) profileStreak.textContent = `${report.streak_days} ημέρες`;
    if (profileMember) {
      const date = localProfile.member_since ? new Date(localProfile.member_since) : null;
      profileMember.textContent = date && !Number.isNaN(date.valueOf())
        ? date.toLocaleDateString('el-GR', { month: 'long', year: 'numeric' })
        : 'Σήμερα';
    }
    drawLocalProgressChart(document.querySelector('.chart-pill[data-user-range].is-selected')?.dataset.userRange || 'week');

    const therapistStats = document.querySelectorAll('#screen-therapist .therapist-stats-row .stat-mini-card');
    const statValues = [report.messages, report.xp, report.completed];
    const statLabels = ['Μηνύματα στην τοπική ΤΝ', 'Κερδισμένοι πόντοι', 'Ολοκληρώσεις'];
    therapistStats.forEach((card, index) => {
      const value = card.querySelector('.stat-num');
      const label = card.querySelector('.stat-lbl');
      if (value) value.textContent = statValues[index] ?? 0;
      if (label) label.textContent = statLabels[index] || '';
    });

    const modes = [
      ['companion', 'συνομιλία'],
      ['forbidden', 'Πες το αλλιώς'],
      ['defend', 'Επιχείρημα'],
      ['simulator', 'Προσομοιωτής'],
    ];
    const rows = document.querySelectorAll('#therapist-overview-chart .bar-chart-row');
    rows.forEach((row, index) => {
      const [mode, label] = modes[index] || [];
      if (!mode) return;
      const stats = report.by_mode?.[mode] || { sessions: 0, completed: 0 };
      row.querySelector('.bar-name').textContent = label;
      row.querySelector('.bar-val').textContent = `${stats.completed}/${stats.sessions}`;
      const completionRate = stats.sessions ? Math.min(1, stats.completed / stats.sessions) : 0;
      row.querySelector('.bar-fill').style.width = `${Math.round(completionRate * 100)}%`;
    });
    const therapistDelta = document.querySelector('#therapist-overview-chart .chart-delta-pill');
    if (therapistDelta) therapistDelta.textContent = 'Ολοκληρώσεις / συνεδρίες';
    const therapistChart = document.getElementById('therapist-overview-chart');
    if (therapistChart) therapistChart.setAttribute('aria-label', 'Πρόοδος ανά δραστηριότητα. Οι μπάρες δείχνουν ολοκληρώσεις προς συνολικές συνεδρίες.');

    const activityList = document.querySelector('#screen-therapist .patients-list');
    if (activityList) {
      activityList.innerHTML = '';
      const activeModes = modes.filter(([mode]) => (report.by_mode?.[mode]?.sessions || 0) > 0);
      if (!activeModes.length) {
        const empty = document.createElement('p');
        empty.className = 'kpi-lbl';
        empty.textContent = 'Οι συνομιλίες και οι ολοκληρωμένες ασκήσεις με το τοπική ΤΝ θα εμφανιστούν εδώ.';
        activityList.append(empty);
      }
      activeModes.forEach(([mode, label]) => {
        const stats = report.by_mode[mode];
        const card = document.createElement('article');
        card.className = 'patient-card';
        card.dataset.completed = String(stats.completed);
        card.dataset.sessions = String(stats.sessions);
        const summary = document.createElement('button');
        summary.type = 'button';
        summary.className = 'patient-summary-btn';
        const avatar = document.createElement('span');
        avatar.className = 'patient-avatar';
        avatar.textContent = label.slice(0, 1);
        const info = document.createElement('span');
        info.className = 'patient-info';
        const top = document.createElement('span');
        top.className = 'patient-top-line';
        const name = document.createElement('span');
        name.className = 'patient-name';
        name.textContent = label;
        const status = document.createElement('span');
        status.className = `patient-status ${stats.completed ? 'status-good' : 'status-warn'}`;
        status.textContent = `${stats.completed}/${stats.sessions}`;
        top.append(name, status);
        const focus = document.createElement('span');
        focus.className = 'patient-focus';
        focus.textContent = `${stats.sessions} συνεδρίες · ${stats.completed} ολοκληρώσεις`;
        const bar = document.createElement('span');
        bar.className = 'patient-bar';
        const fill = document.createElement('span');
        fill.className = 'patient-bar-fill';
        fill.style.width = `${stats.sessions ? Math.round((stats.completed / stats.sessions) * 100) : 0}%`;
        bar.append(fill);
        info.append(top, focus, bar);
        summary.append(avatar, info);
        const details = document.createElement('div');
        details.className = 'patient-details';
        details.innerHTML = `<div class="patient-detail-row"><span>Μηνύματα</span><strong>${stats.messages}</strong></div><div class="patient-detail-row"><span>Κερδισμένοι πόντοι</span><strong>${stats.xp}</strong></div><div class="patient-detail-row"><span>Αποθήκευση</span><strong>Μόνο τοπικά</strong></div>`;
        card.append(summary, details);
        activityList.append(card);
      });
    }
  }

  function renderHubXP() {
    const streak = document.querySelector('#screen-hub .streak-badge');
    if (!streak) return;
    const totalXp = Number(localTrainingReport.xp || 0) + Number(gameProgress?.total_xp || 0);
    streak.textContent = `✨ ${totalXp} πόντοι · ${Number(localTrainingReport.completed || 0)} ολοκληρώσεις`;
  }

  function playXpSound() {
    if (!document.getElementById('setting-xp-sounds')?.checked) return;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    const context = new AudioContextClass();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.setValueAtTime(660, context.currentTime);
    oscillator.frequency.setValueAtTime(880, context.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.28);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + 0.28);
    oscillator.onended = () => context.close();
  }

  function applyUiSettings() {
    const voiceEnabled = document.getElementById('setting-voice-enabled')?.checked ?? true;
    const choicesEnabled = document.getElementById('setting-quick-choices')?.checked ?? true;
    document.querySelectorAll('.voice-trigger-btn').forEach((button) => { button.hidden = !voiceEnabled; });
    document.querySelectorAll('.choice-boxes-grid:not(.chat-topic-choices), .choice-boxes-stack').forEach((choices) => {
      choices.hidden = !choicesEnabled;
    });
  }

  [
    ['setting-voice-enabled', 'noema_voice_enabled', true],
    ['setting-quick-choices', 'noema_quick_choices', true],
    ['setting-xp-sounds', 'noema_xp_sounds', false],
  ].forEach(([id, key, defaultValue]) => {
    const control = document.getElementById(id);
    if (!control) return;
    const saved = localStorage.getItem(key);
    control.checked = saved === null ? defaultValue : saved === 'true';
    control.addEventListener('change', () => {
      localStorage.setItem(key, String(control.checked));
      applyUiSettings();
    });
  });
  applyUiSettings();

  function clearConversation(screen, thread) {
    if (screen.id === 'screen-chat') {
      renderChatTopicPicker(thread);
      return;
    }
    thread.innerHTML = '';
    thread.dataset.localAiReady = 'true';
    localAiSessions.set(screen.id, crypto.randomUUID());
    const greetings = {
      'screen-chat': 'Ξεκινήσαμε νέα συνομιλία. Τι θέλεις να συζητήσουμε ή να εξασκήσουμε;',
      'screen-mg-forbidden': 'Νέα προσπάθεια! Περιέγραψε τον στόχο χωρίς τις απαγορευμένες λέξεις.',
      'screen-mg-defend': 'Νέα προσπάθεια! Πες μου τη θέση σου και τον πρώτο λόγο που την υποστηρίζει.',
      'screen-mg-simulator': 'Η αποστολή είναι έτοιμη. Ξεκίνα μιλώντας στον χαρακτήρα της πόλης.',
    };
    appendLocalMessage(thread, greetings[screen.id] || 'Μπορούμε να ξεκινήσουμε.', 'bot');
  }

  function appendRoundButton(screen, thread, mode) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'choice-pill-box local-ai-new-round';
    button.textContent = mode === 'companion' ? 'Νέα συνομιλία' : 'Νέα προσπάθεια';
    button.addEventListener('click', () => clearConversation(screen, thread));
    thread.append(button);
    thread.scrollTop = thread.scrollHeight;
  }

  function appendLocalMessage(thread, text, sender) {
    const row = document.createElement('article');
    row.className = `msg-row msg-${sender}`;
    const bubble = document.createElement('div');
    bubble.className = `msg-bubble ${sender}-bubble`;
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    bubble.append(paragraph);
    row.append(bubble);
    if (sender === 'user') {
      const time = document.createElement('time');
      time.className = 'msg-time';
      time.textContent = 'Τώρα';
      row.append(time);
    }
    thread.append(row);
    thread.scrollTop = thread.scrollHeight;
    return row;
  }

  function renderChatTopicPicker(thread = document.getElementById('chat-thread')) {
    if (!thread) return;
    activeChatTopic = null;
    thread.replaceChildren();
    const separator = document.createElement('div');
    separator.className = 'date-separator';
    const today = document.createElement('span');
    today.textContent = 'Σήμερα';
    separator.append(today);
    const template = document.getElementById('chat-topic-gate-template');
    thread.append(separator);
    if (template) thread.append(template.content.cloneNode(true));
    thread.dataset.localAiReady = 'false';
    const composer = document.getElementById('chat-composer');
    if (composer) composer.hidden = true;
    const input = composer?.querySelector('.composer-input');
    if (input) { input.value = ''; input.placeholder = 'Μίλησε ή γράψε αφού επιλέξεις κατηγορία…'; }
    const chip = document.getElementById('chat-topic-chip');
    if (chip) chip.textContent = '';
  }

  function selectChatTopic(topicId) {
    const topic = CHAT_TOPICS[topicId];
    const thread = document.getElementById('chat-thread');
    if (!topic || !thread) return;
    activeChatTopic = topicId;
    thread.querySelector('#chat-topic-gate')?.remove();
    thread.dataset.localAiReady = 'true';
    localAiSessions.set('screen-chat', crypto.randomUUID());
    const composer = document.getElementById('chat-composer');
    if (composer) composer.hidden = false;
    const input = composer?.querySelector('.composer-input');
    if (input) input.placeholder = `Μίλησε ή γράψε σχετικά με: ${topic.title.toLocaleLowerCase('el-GR')}…`;
    const chip = document.getElementById('chat-topic-chip');
    if (chip) chip.textContent = `Θέμα: ${topic.title}`;
    appendLocalMessage(thread, topic.opening, 'bot');
    announceToOS(`Επιλέχθηκε η κατηγορία ${topic.title}. Μπορείς τώρα να μιλήσεις ή να γράψεις.`);
  }

  renderChatTopicPicker();
  document.getElementById('screen-chat')?.addEventListener('click', (event) => {
    const choice = event.target.closest('[data-chat-topic]');
    if (choice) selectChatTopic(choice.dataset.chatTopic);
  });

  document.querySelectorAll('.chat-composer').forEach((composer) => {
    const input = composer.querySelector('.composer-input');
    const sendButton = composer.querySelector('.send-btn');
    const voiceButton = composer.querySelector('.voice-trigger-btn');
    const screen = composer.closest('.screen');
    const thread = screen?.querySelector('.chat-thread, .mg-thread');
    if (!input || !sendButton || !thread) return;
    const mode = modeByScreen[screen.id];
    if (!mode) return;

    const sendMessage = async () => {
      const message = input.value.trim();
      if (!message || aiBusy) return;
      if (mode === 'companion' && !activeChatTopic) {
        renderChatTopicPicker(thread);
        announceToOS('Διάλεξε πρώτα μία κατηγορία συνομιλίας.');
        return;
      }
      aiBusy = true;
      thread.querySelector('.local-ai-new-round')?.remove();
      input.disabled = true;
      sendButton.disabled = true;
      input.value = '';
      if (thread.dataset.localAiReady !== 'true') clearConversation(screen, thread);
      appendLocalMessage(thread, message, 'user');
      const loading = appendLocalMessage(thread, 'Σκέφτομαι…', 'bot');
      try {
        const result = await aiRequest('/api/chat', {
          session_id: getLocalAiSession(screen.id),
          mode,
          message,
          context: {
            ...getScreenContext(screen),
            practice_language: trainingSettings.language,
            challenge_level: trainingSettings.challenge,
            response_detail: trainingSettings.responseDetail,
          },
        });
        if (Number(result.thinking_delay_ms) > 0) {
          const delay = Math.min(1800, Math.max(250, Number(result.thinking_delay_ms)));
          await new Promise((resolve) => window.setTimeout(resolve, delay));
        }
        loading.remove();
        appendLocalMessage(thread, result.reply, 'bot');
        if (result.xp_awarded) {
          appendLocalMessage(thread, `Η άσκηση ολοκληρώθηκε · +${result.xp_awarded} πόντοι`, 'bot');
          playXpSound();
        }
        updateLocalProgress(result.report);
        if (result.completed || mode === 'companion') appendRoundButton(screen, thread, mode);
      } catch (error) {
        loading.remove();
        appendLocalMessage(thread, `Δεν ήταν δυνατή η σύνδεση με το AI: ${error.message}`, 'bot');
        input.value = message;
      } finally {
        aiBusy = false;
        input.disabled = false;
        sendButton.disabled = false;
        input.focus();
      }
      if (blindMode) announceToOS('Το μήνυμα στάλθηκε.');
    };

    sendButton.addEventListener('click', sendMessage);
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        sendMessage();
      }
    });

    if (voiceButton && voiceButton.id !== 'btn-open-voice') {
      let lastChatSpeechRaw = '';
      const speechNote = document.getElementById('chat-speech-correction');
      const speechNoteText = document.getElementById('chat-speech-correction-text');
      document.getElementById('btn-chat-use-raw')?.addEventListener('click', () => {
        input.value = lastChatSpeechRaw;
        speechNote.hidden = true;
        input.focus();
      });
      voiceButton.addEventListener('click', () => {
        const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRec) {
          appendLocalMessage(thread, 'Η υπαγόρευση δεν υποστηρίζεται από αυτόν τον browser. Μπορείς να γράψεις το μήνυμα.', 'bot');
          return;
        }
        const rec = new SpeechRec();
        if (!('processLocally' in rec)) {
          appendLocalMessage(thread, 'Η φωνητική αναγνώριση εκτός σύνδεσης δεν υποστηρίζεται σε αυτόν τον browser. Μπορείς να γράψεις το μήνυμα.', 'bot');
          return;
        }
        rec.processLocally = true;
        rec.lang = 'el-GR';
        rec.interimResults = false;
        voiceButton.disabled = true;
        rec.onresult = async (event) => {
          lastChatSpeechRaw = event.results[0]?.[0]?.transcript?.trim() || '';
          if (!lastChatSpeechRaw) return;
          const corrected = await correctSpokenTranscript(lastChatSpeechRaw, input.placeholder);
          input.value = corrected;
          speechNoteText.textContent = corrected === lastChatSpeechRaw
            ? `Απομαγνητοφώνηση: «${lastChatSpeechRaw}». Έλεγξέ την πριν από την αποστολή.`
            : `Ακούστηκε: «${lastChatSpeechRaw}» · Πρόταση: «${corrected}». Έλεγξε το κείμενο πριν από την αποστολή.`;
          speechNote.hidden = false;
          input.focus();
        };
        rec.onerror = () => appendLocalMessage(thread, 'Δεν έγινε πρόσβαση στο μικρόφωνο ή δεν ήταν διαθέσιμο το ελληνικό πακέτο φωνής. Έλεγξε την άδεια και τη γλώσσα εκτός σύνδεσης.', 'bot');
        rec.onend = () => { voiceButton.disabled = false; };
        try { rec.start(); } catch (_) { voiceButton.disabled = false; appendLocalMessage(thread, 'Δεν ήταν δυνατή η εκκίνηση της εκτός σύνδεσης υπαγόρευσης.', 'bot'); }
      });
    }
  });

  // Structured, voice-first games. Only scores/progression leave this device; transcripts stay in memory.
  const GAME_CONFIG = {
    forbidden: { code:'forbidden_word', title:'Πες το αλλιώς', skill:'circumlocution', icon:'💬', levels:[
      ['Περίγραψε το αντικείμενο χωρίς το όνομά του.','Ομπρέλα',['Στέκομαι πάνω από το κεφάλι όταν ο καιρός χαλάει.','Με κρατάς για να μείνεις στεγνός.','Έχω ύφασμα και λαβή.'],['ομπρέλα','βροχή','νερό','ανοίγω']],
      ['Πες τι είναι χωρίς να χρησιμοποιήσεις τη λέξη.','Κλειδί',['Είναι μικρό και μεταλλικό.','Το χρησιμοποιώ για να μπω στο σπίτι.','Ταιριάζει σε μια κλειδαριά.'],['κλειδί','πόρτα','κλειδαριά']],
      ['Δώσε τρία στοιχεία για να μαντέψω.','Οδοντόβουρτσα',['Τη χρησιμοποιώ το πρωί και το βράδυ.','Έχει μικρές τρίχες.','Με βοηθά να φροντίζω τα δόντια μου.'],['οδοντόβουρτσα','δόντια','βούρτσα']],
      ['Περιέγραψε τη χρήση και το σχήμα του.','Ποδήλατο',['Έχει δύο ρόδες.','Κινούμαι με πετάλια.','Το χρησιμοποιώ για μετακίνηση και άσκηση.'],['ποδήλατο','ρόδες','πετάλια']],
      ['Πες μια σύντομη περιγραφή που να το ξεχωρίζει.','Θερμός',['Κρατά το ρόφημά μου ζεστό ή κρύο.','Έχει καπάκι και το παίρνω μαζί μου.','Είναι δοχείο για το δρόμο.'],['θερμός','ρόφημα','ζεστό']]]
    },
    journalist:{code:'journalist',title:'Ο Δημοσιογράφος',skill:'narrative',icon:'📰',levels:[
      ['Μικρό ρεπορτάζ: πες ποιος έκανε τι και πού.','Ο Νίκος βρήκε ένα γατάκι στην πλατεία.',['Νίκος','στην πλατεία','το πρωί','βρήκε ένα γατάκι','καθώς πήγαινε σχολείο']],
      ['Οργάνωσε τα γεγονότα σε μια καθαρή αφήγηση.','Η Μαρία βοήθησε έναν ποδηλάτη στο πάρκο.',['Μαρία','στο πάρκο','χθες το απόγευμα','βοήθησε έναν ποδηλάτη','όταν έσπασε η αλυσίδα']],
      ['Πες ένα ρεπορτάζ με αρχή και αποτέλεσμα.','Μια ομάδα φύτεψε δέντρα στην αυλή.',['μια ομάδα μαθητών','στη σχολική αυλή','την Παρασκευή','φύτεψε δέντρα','για να κάνει τον χώρο πιο πράσινο']],
      ['Περιέγραψε ποιος, πού, πότε, τι και πώς.','Ένα βιβλίο βρέθηκε στον σταθμό.',['ένας επιβάτης','στον σταθμό','νωρίς το πρωί','βρήκε ένα βιβλίο','και το παρέδωσε στο γραφείο']],
      ['Παρουσίασε ολοκληρωμένη είδηση με όλες τις πληροφορίες.','Η γειτονιά οργάνωσε γιορτή.',['οι κάτοικοι της γειτονιάς','στην κεντρική πλατεία','το Σάββατο','οργάνωσαν μια γιορτή','με μουσική και παιχνίδια']]]
    },
    grammar:{code:'grammar_companion',title:'Σύντροφος Γραμματικής',skill:'syntax',icon:'🧩',levels:[
      ['Διάλεξε τις σωστές λέξεις και πες ολόκληρη την πρόταση.','Τα παιδιά ___ στο πάρκο.',['παίζει','παίζουν','παίζω'],['παίζουν']],
      ['Βάλε τη σωστή κατάληξη και μίλησε καθαρά.','Χθες η Άννα ___ ένα βιβλίο.',['διαβάζει','διάβασε','διαβάζουμε'],['διάβασε']],
      ['Συμφώνησε σωστά το άρθρο και το ουσιαστικό.','___ μικρή γάτα κοιμάται.',['Ο','Η','Τα'],['Η']],
      ['Ολοκλήρωσε με σωστό μέλλοντα.','Αύριο εμείς ___ στο μουσείο.',['πήγαμε','πηγαίνουμε','θα πάμε'],['θα πάμε']],
      ['Φτιάξε σύνθετη αλλά γραμματικά σωστή πρόταση.','Θέλω να πάω βόλτα, ___ βρέχει.',['επειδή','αλλά','ώστε'],['αλλά']]]
    },
    thinking:{code:'thinking_companion',title:'Σύντροφος Σκέψης',skill:'communication_repair',icon:'💭',levels:[
      ['Κάνε την ασαφή σκέψη πιο συγκεκριμένη: τι χρειάζεσαι και γιατί;','«Δεν ξέρω τι να κάνω.»',['μια επιλογή','ένα σχέδιο','βοήθεια','έναν φίλο']],
      ['Διευκρίνισε πότε και πού συνέβη αυτό.','«Ήταν περίεργη μέρα.»',['το πρωί','στο σχολείο','στο σπίτι','στη δουλειά']],
      ['Πες τι έγινε, πώς ένιωσες και τι θα βοηθούσε.','«Κάτι με ενόχλησε.»',['με διέκοψαν','δεν με άκουσαν','χρειάζομαι χρόνο','θέλω να εξηγήσω']],
      ['Οργάνωσε την ιδέα σε στόχο και επόμενο βήμα.','«Θέλω να αλλάξω κάτι.»',['να μάθω κάτι νέο','να ξεκινήσω σήμερα','να ζητήσω βοήθεια','να φτιάξω πρόγραμμα']],
      ['Μετέτρεψε την ασαφή σκέψη σε σαφές μήνυμα προς κάποιον.','«Δεν πάει καλά.»',['τι συνέβη','πότε άρχισε','τι χρειάζομαι','ποιος μπορεί να βοηθήσει']]]
    },
    emotion:{code:'emotion_island',title:'Νησί Συναισθημάτων',skill:'vocabulary',icon:'🏝️',levels:[
      ['Διάλεξε τη λέξη που ταιριάζει και πες γιατί.','Το λεωφορείο έφυγε λίγο πριν φτάσω.',['χαρά','απογοήτευση','ηρεμία','περηφάνια'],['απογοήτευση']],
      ['Ονόμασε το συναίσθημα και περιέγραψε ένα σημάδι του.','Αύριο παρουσιάζω κάτι μπροστά σε κόσμο.',['ανησυχία','ενθουσιασμός','βαρεμάρα','ανακούφιση'],['ανησυχία']],
      ['Βρες ακριβέστερη λέξη από το «άσχημα».','Κάποιος πήρε το παιχνίδι μου χωρίς να ρωτήσει.',['θυμός','περηφάνια','έκπληξη','ηρεμία'],['θυμός']],
      ['Πες το συναίσθημα και μια ανάγκη που μπορεί να κρύβεται από πίσω.','Ένας φίλος ακύρωσε το σχέδιό σας.',['λύπη','ανακούφιση','ζήλια','ενθουσιασμός'],['λύπη']],
      ['Ξεχώρισε δύο κοντινά συναισθήματα και εξήγησε την επιλογή σου.','Περίμενες καιρό για κάτι που τελικά πέτυχες.',['ικανοποίηση','ανησυχία','θυμός','απογοήτευση'],['ικανοποίηση']]]
    },
    defend:{code:'defend_your_idea',title:'Υπερασπίσου την Ιδέα σου',skill:'argumentation',icon:'⚖️',levels:[
      ['Διάλεξε θέση και πες έναν λόγο.','Πόλη ή εξοχή;',['Στην πόλη','Στην εξοχή']],['Πες τη θέση σου και δώσε ένα παράδειγμα.','Βιβλίο ή ταινία;',['Βιβλίο','Ταινία']],['Δώσε θέση, λόγο και παράδειγμα.','Θάλασσα ή βουνό;',['Θάλασσα','Βουνό']],['Στήριξε την επιλογή σου και απάντησε σε πιθανή αντίρρηση.','Ποδήλατο ή λεωφορείο;',['Ποδήλατο','Λεωφορείο']],['Κάνε ολοκληρωμένο επιχείρημα με συμπέρασμα.','Ομαδική εργασία ή ατομική;',['Ομαδική','Ατομική']]]
    },
    daily:{code:'daily_life_simulator',title:'Καθημερινές Συνομιλίες',skill:'pragmatics',icon:'🏙️',levels:[
      ['Καφετέρια: χαιρέτησε, παράγγειλε και ζήτησε ευγενικά αλλαγή.','Ο/Η barista περιμένει την παραγγελία σου.',['καφέ','τσάι','χυμό','γάλα βρώμης']],
      ['Ζήτησε οδηγίες και επανέλαβε τον προορισμό σου.','Θέλεις να πας στο μουσείο.',['μουσείο','σταθμό','φαρμακείο','πλατεία']],
      ['Στον γιατρό: περιέγραψε με σαφήνεια πώς αισθάνεσαι.','Σε ρωτούν τι σε φέρνει σήμερα.',['πονάει ο λαιμός μου','έχω πονοκέφαλο','νιώθω κουρασμένος','θέλω να εξηγήσω']],
      ['Σε φαρμακείο: ζήτησε βοήθεια να εντοπίσεις ένα προϊόν.','Μίλησε στον/στη φαρμακοποιό χωρίς να ζητήσεις ιατρική συμβουλή.',['πού είναι τα επιθέματα','πού είναι οι βιταμίνες','πού είναι τα χαρτομάντιλα','θέλω να ρωτήσω']],
      ['Στον σταθμό: ζήτησε εισιτήριο και διευκρίνισε ώρα αναχώρησης.','Ο/Η υπάλληλος είναι έτοιμος/η να σε εξυπηρετήσει.',['εισιτήριο για την Πάτρα','ώρα αναχώρησης','από ποια αποβάθρα','πόσο κοστίζει']]]
    }
  };
let activeGame=null, activeGameLevel=1, gameStage=0, gameScores=[], gameRoundAnswers=[], skippedGameStages=0, gameTranscript='', gameRec=null, gameAttemptStart=0, gameLevelCompleted=false, gameProgress={games:{},badges:[],cosmetics:[],equipped:null};
  const gameLocalKey=()=>`verbloom_games_${localProfile.id||'guest'}`;
  const gameNormalize=s=>String(s||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('el-GR');
  function gameLevelData(game,level){const row=game.levels[level-1];return {prompt:row[0],scene:row[1],options:row[2]||[],need:row[3]||[]}}
  function getUnlockedLevel(code){const record=gameProgress.games?.[code]||{};return Math.min(activeGame?.levels.length||5,Math.max(1,Number(record.unlocked_level||1)))}
  function saveGameLocal(){localStorage.setItem(gameLocalKey(),JSON.stringify(gameProgress))}
  async function loadGameProgress(){
    const empty={games:{},badges:[],cosmetics:[],equipped:null,total_xp:0};
    let local={...empty};
    try{local=JSON.parse(localStorage.getItem(gameLocalKey())||JSON.stringify(empty))}catch(_){local={...empty}}
    if(authToken){
      try{
        const remote=await accountRequest('/api/me/games/progress');
        gameProgress={...local,...remote,total_xp:Math.max(Number(local.total_xp||0),Number(remote.total_xp||0)),games:{...local.games,...remote.games}};
        for(const [code,record] of Object.entries(local.games||{})){
          const remoteRecord=gameProgress.games[code]||{unlocked_level:1,levels:{}};
          remoteRecord.levels={...record.levels,...remoteRecord.levels};for(const [n,lr] of Object.entries(record.levels||{})){const rr=remoteRecord.levels[n];if(rr)remoteRecord.levels[n]={...lr,...rr,best_stars:Math.max(Number(lr.best_stars||0),Number(rr.best_stars||0)),best_score:Math.max(Number(lr.best_score||0),Number(rr.best_score||0))}}
          remoteRecord.unlocked_level=Math.max(Number(record.unlocked_level||1),Number(remoteRecord.unlocked_level||1));
          gameProgress.games[code]=remoteRecord;
        }
        saveGameLocal();
      }catch(_){gameProgress=local}
    }else gameProgress=local;
    renderGameMeta();
  }

  const COSMETIC_CATALOG=[['leaf_crown','Στεφάνι φύλλων','🌿',50],['sun_spark','Ηλιακή λάμψη','☀️',100],['violet_bloom','Μωβ άνθος','🌸',200],['coral_bow','Κοραλλί φιόγκος','🎀',350],['golden_wings','Χρυσά φτερά','🪽',500],['rainbow_petals','Πέταλα ουράνιου τόξου','🌈',750]];
  const BADGE_CATALOG=[['first_voice','Πρώτη φωνή','Ολοκλήρωσε το πρώτο επίπεδο'],['bright_bloom','Λαμπρό άνθος','Κέρδισε 25 αστέρια'],['storyteller','Αφηγητής','Ολοκλήρωσε όλα τα επίπεδα του Δημοσιογράφου'],['island_explorer','Εξερευνητής νησιών','Ολοκλήρωσε όλα τα επίπεδα του Νησιού Συναισθημάτων'],['daily_hero','Ήρωας της ημέρας','Ολοκλήρωσε όλα τα επίπεδα του Προσομοιωτή Καθημερινής Ζωής'],['verbloom_master','Πρωταθλητής Verbloom','Ολοκλήρωσε ένα επίπεδο σε κάθε παιχνίδι']];
  function renderGameMeta(){
    const accessory=document.getElementById('game-mascot-accessory');const worn=COSMETIC_CATALOG.find(item=>item[0]===gameProgress.equipped);if(accessory)accessory.textContent=worn?worn[2]:'';
    const xp=Number(gameProgress.total_xp||0),allXp=xp+Number(localTrainingReport.xp||0),level=Math.floor(allXp/100)+1,needed=100-(allXp%100);const xpEl=document.getElementById('games-xp-summary');if(xpEl)xpEl.textContent=`Επίπεδο ${level} · ${xp} πόντοι παιχνιδιών · ${needed} πόντοι για το επόμενο`;const profileXP=document.getElementById('profile-level-xp');if(profileXP)profileXP.textContent=`Επίπεδο ${level} · ${allXp} πόντοι`;const chatLevel=document.getElementById('chat-level-badge');if(chatLevel)chatLevel.textContent=`Επίπεδο ${level}`;
    const badges=document.getElementById('games-badges');if(badges)badges.innerHTML=BADGE_CATALOG.map(([id,name,desc])=>`<span class="game-badge" title="${desc}" aria-label="${name}: ${gameProgress.badges?.includes(id)?'κερδισμένο':'κλειδωμένο'}">${gameProgress.badges?.includes(id)?'🏅':'🔒'} ${name}</span>`).join('');
    const shelf=document.getElementById('games-cosmetics');if(shelf)shelf.innerHTML=COSMETIC_CATALOG.map(([id,name,emoji,threshold])=>{const owned=gameProgress.cosmetics?.includes(id)||xp>=threshold;const equipped=gameProgress.equipped===id;return `<button type="button" class="game-cosmetic ${equipped?'is-equipped':''}" data-cosmetic="${id}" ${owned?'':'disabled'} title="${owned?'Επίλεξε εμφάνιση':`Ξεκλειδώνει στα ${threshold} πόντοι`}">${emoji} ${name}${owned?(equipped?' · Επιλεγμένο':''):` · ${threshold} πόντοι`}</button>`}).join('');
    shelf?.querySelectorAll('[data-cosmetic]').forEach(b=>b.addEventListener('click',async()=>{const id=b.dataset.cosmetic;if(authToken){try{await accountRequest('/api/me/games/cosmetics',{method:'PUT',body:{cosmetic_code:id}})}catch(_){}}gameProgress.equipped=id;saveGameLocal();renderGameMeta()}));
    renderHubXP();
  }
  function renderLevelTrack(){const track=document.getElementById('game-level-track');if(!track||!activeGame)return;const unlocked=getUnlockedLevel(activeGame.code),saved=gameProgress.games?.[activeGame.code]?.levels||{};track.innerHTML=activeGame.levels.map((_,i)=>{const n=i+1,open=n<=unlocked||activeGameAssignments.some(a=>a.game_code===activeGame.code&&Number(a.level_number)===n),stars=saved[n]?.best_stars||0;return `<button class="game-level-chip ${n===activeGameLevel?'is-current':''}" type="button" data-level="${n}" ${open?'':'disabled'} aria-label="Επίπεδο ${n}${open?'':' κλειδωμένο'}">${open?(stars?'⭐'.repeat(stars):n):'🔒'}</button>`}).join('');track.querySelectorAll('[data-level]').forEach(b=>b.addEventListener('click',()=>startGameLevel(Number(b.dataset.level))));}
  function gameStageSpec(){
    const d=gameLevelData(activeGame,activeGameLevel),s=gameStage,c=activeGame.code;
    const cards=(values)=>values.filter(Boolean).map(([label,text])=>({label,text}));
    const cap=value=>value?value[0].toLocaleUpperCase('el-GR')+value.slice(1):'';const defendChoice=d.options.find(value=>gameRoundAnswers.some(answer=>gameNormalize(answer).includes(gameNormalize(value))))||d.options[0];const hasDefendStance=gameRoundAnswers.some(answer=>d.options.some(value=>gameNormalize(answer).includes(gameNormalize(value))));
    const journalist=[
      {prompt:'Ποιος συμμετέχει και σε ποιο μέρος γίνεται το γεγονός;',scene:d.scene,cards:cards([['Ποιος;',d.options[0]],['Πού;',d.options[1]]]),groups:[[d.options[0]],[d.options[1]]],example:`${cap(d.options[0])} βρίσκεται ${d.options[1]}.`},
      {prompt:'Τι έγινε και πότε;',scene:'Συνέχισε το ίδιο ρεπορτάζ με την πράξη και τον χρόνο.',cards:cards([['Τι συνέβη;',d.options[3]],['Πότε;',d.options[2]]]),groups:[[d.options[2]],[d.options[3]]],example:`${cap(d.options[0])} ${d.options[3]} ${d.options[2]}.`},
      {prompt:'Πώς εξελίχθηκε ή ποιο ήταν το αποτέλεσμα;',scene:'Κλείσε το ρεπορτάζ με την τελευταία σημαντική λεπτομέρεια.',cards:cards([['Πώς / αποτέλεσμα',d.options[4]]]),groups:[[d.options[4]]],example:`${cap(d.options[0])} ${d.options[3]} ${d.options[2]} ${d.options[4]}.`}
    ];
    const grammarExamples=[
      ['Τα παιδιά παίζουν στο πάρκο.','Το «τα παιδιά» είναι πληθυντικός, γι’ αυτό λέμε «παίζουν».','Τα παιδιά παίζουν μαζί κάθε απόγευμα.'],
      ['Χθες η Άννα διάβασε ένα βιβλίο.','Το «χθες» δείχνει παρελθόν, γι’ αυτό λέμε «διάβασε».','Χθες ο Νίκος διάβασε ένα παραμύθι.'],
      ['Η μικρή γάτα κοιμάται.','Η λέξη «γάτα» είναι θηλυκή, γι’ αυτό λέμε «η μικρή γάτα».','Η γειτονική γάτα κοιμάται ήσυχα.'],
      ['Αύριο εμείς θα πάμε στο μουσείο.','Το «αύριο» δείχνει μέλλοντα, γι’ αυτό λέμε «θα πάμε».','Αύριο θα πάμε μαζί στη βιβλιοθήκη.'],
      ['Θέλω να πάω βόλτα, αλλά βρέχει.','Το «αλλά» συνδέει δύο ιδέες που έχουν αντίθεση.','Θα παίξω έξω, αλλά πρώτα θα τελειώσω το διάβασμα.']
    ][activeGameLevel-1];
    const grammar=[
      {prompt:d.prompt,scene:d.scene,cards:d.options.map((x,i)=>({label:`Επιλογή ${i+1}`,text:x})),groups:[[d.need[0]]],example:grammarExamples[0]},
      {prompt:`Εξήγησε ποιο στοιχείο δείχνει ότι «${d.need[0]}» είναι η σωστή μορφή.`,scene:d.scene,cards:cards([['Σκέψου το στοιχείο',grammarExamples[1]]]),groups:[[d.need[0]],[...['γιατί','επειδή','δείχνει','σημαίνει','γι αυτό']]],example:grammarExamples[1]},
      {prompt:`Φτιάξε μια καινούρια πρόταση χρησιμοποιώντας σωστά το «${d.need[0]}».`,scene:'Άλλαξε το παράδειγμα, αλλά κράτησε τον ίδιο γραμματικό στόχο.',cards:cards([['Νέο παράδειγμα',grammarExamples[2]]]),groups:[[d.need[0]]],minWords:4,example:grammarExamples[2]}
    ];
    const thoughtExamples=[
      ['Θέλω να φτιάξω ένα σχέδιο, επειδή χρειάζομαι βοήθεια.','Αυτό με δυσκολεύει όταν είμαι στο σχολείο.','Πρώτα θα ζητήσω βοήθεια από έναν φίλο.'],
      ['Η μέρα μου ήταν περίεργη, κυρίως στο σχολείο.','Το πρωί στο σχολείο συνέβη κάτι απρόσμενο.','Θα εξηγήσω τι έγινε όταν γυρίσω σπίτι.'],
      ['Με διέκοψαν και δεν πρόλαβα να εξηγήσω.','Αυτό με ενόχλησε όταν προσπαθούσα να μιλήσω.','Θα ζητήσω λίγο χρόνο για να ολοκληρώσω.'],
      ['Θέλω να μάθω κάτι νέο και να ξεκινήσω σήμερα.','Σήμερα στο σπίτι μπορώ να ξεκινήσω με ένα μικρό βήμα.','Πρώτα θα φτιάξω ένα μικρό πρόγραμμα.'],
      ['Θέλω να μάθω τι συνέβη και ποιος μπορεί να με βοηθήσει.','Αυτό συμβαίνει στη δουλειά από την περασμένη εβδομάδα.','Θα μιλήσω σε κάποιον και θα ζητήσω βοήθεια.']
    ][activeGameLevel-1];
    const thinking=[
      {prompt:'Πες την ασαφή σκέψη πιο συγκεκριμένα.',scene:d.scene,cards:cards([['Μια πιθανότητα',d.options[0]],['Ένα σχέδιο',d.options[1]]]),groups:[[...d.options]],minWords:4,example:thoughtExamples[0]},
      {prompt:'Πρόσθεσε πότε ή πού συνέβη αυτό.',scene:d.scene,cards:cards([['Πότε;',d.options[0]],['Πού;',d.options[1]]]),groups:[['όταν','σχολείο','πρωί','σπίτι','δουλειά','σήμερα','χθες','αύριο','εβδομάδα','πριν','μετά']],example:thoughtExamples[1]},
      {prompt:'Πες τι έγινε και ποιο επόμενο βήμα θα σε βοηθούσε.',scene:d.scene,cards:cards([['Τι συνέβη;',d.options[0]],['Τι χρειάζομαι;',d.options[2]]]),groups:[['θα','ζητήσω','δοκιμάσω','οργανώσω','μιλήσω','ξεκινήσω','κάνω','ετοιμάσω','φτιάξω','εξηγήσω','πρόγραμμα','πλάνο','βοήθεια']],minWords:4,example:thoughtExamples[2]}
    ];
    const emotionExamples=[
      [`Νιώθω ${d.need[0]}, επειδή το λεωφορείο έφυγε πριν φτάσω.`,`Ανησυχώ επειδή αύριο θα μιλήσω μπροστά σε κόσμο.`,`Θυμώνω όταν κάποιος παίρνει τα πράγματά μου χωρίς να ρωτήσει.`,`Λυπάμαι επειδή ο φίλος μου ακύρωσε το σχέδιό μας.`,`Νιώθω ικανοποίηση που πέτυχα κάτι για το οποίο προσπάθησα.`][activeGameLevel-1],
      `Το γεγονός ήταν: ${d.scene}`, 
      ['Μπορώ να ρωτήσω πότε έρχεται το επόμενο λεωφορείο.','Θα πάρω λίγο χρόνο και θα μιλήσω σε κάποιον.','Θα ζητήσω να μου επιστρέψει το παιχνίδι και θα εξηγήσω γιατί.','Θα μιλήσω με τον φίλο μου και θα κανονίσουμε άλλη μέρα.','Θα χαρώ με την επιτυχία μου και θα ξεκουραστώ.'][activeGameLevel-1]
    ];
    const emotion=[
      {prompt:'Πες με ακρίβεια ποιο συναίσθημα ταιριάζει στην κατάσταση.',scene:d.scene,cards:d.options.map(x=>({label:'Συναίσθημα',text:x})),groups:[[d.need[0]]],example:emotionExamples[0]},
      {prompt:`Εξήγησε ποιο γεγονός προκάλεσε το συναίσθημα «${d.need[0]}».`,scene:d.scene,cards:cards([['Το γεγονός',d.scene]]),groups:[[...d.scene.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('el-GR').split(/[^\p{L}]+/u).filter(w=>w.length>=6)]],example:emotionExamples[1]},
      {prompt:'Πες ένα πρακτικό βήμα που θα μπορούσε να βοηθήσει.',scene:'Σκέψου τι θα έκανες ή τι θα ζητούσες από κάποιον.',cards:cards([['Ζητώ υποστήριξη','Μιλώ σε κάποιον'],['Παίρνω χρόνο','Κάνω ένα μικρό διάλειμμα']]),groups:[['ζητήσω','βοήθεια','μιλήσω','χρόνο','ηρεμήσω','διάλειμμα','ρωτήσω','κανονίσουμε','ξεκουραστώ','επιστρέψει']],minWords:4,example:emotionExamples[2]}
    ];
    const defend=[
      {prompt:'Δήλωσε ποια επιλογή προτιμάς και δώσε έναν λόγο.',scene:d.scene,cards:d.options.map(x=>({label:'Θέση',text:x})),groups:[[...d.options]],minWords:4,example:`${d.options[0]} προτιμώ, επειδή ταιριάζει περισσότερο σε όσα χρειάζομαι.`},
      {prompt:hasDefendStance?'Στήριξε την ίδια θέση με ένα συγκεκριμένο παράδειγμα.':'Δήλωσε θέση, λόγο και παράδειγμα.',scene:hasDefendStance?`Η θέση σου: ${defendChoice}`:d.scene,cards:[],groups:hasDefendStance?[['παραδειγμα','π.χ.','μια φορα','οπως']]:[[...d.options],['γιατι','επειδη'],['παραδειγμα','π.χ.','μια φορα','οπως']],minWords:hasDefendStance?5:7,example:`${defendChoice} προτιμώ, επειδή μπορώ να δώσω ένα συγκεκριμένο παράδειγμα.`},
      {prompt:hasDefendStance?'Κλείσε το επιχείρημα με το σημαντικότερο πλεονέκτημα ή συμπέρασμα.':'Δήλωσε ποια επιλογή προτιμάς και κλείσε με ένα συμπέρασμα.',scene:hasDefendStance?'Σύνδεσε το όφελος με την επιλογή που υποστήριξες.':d.scene,cards:[],groups:hasDefendStance?[['πλεονεκτημα','οφελος','συμπερασμα','γι αυτο','αρα','τελικα','επομενως']]:[[...d.options],['πλεονεκτημα','οφελος','συμπερασμα','γι αυτο','αρα','τελικα','επομενως']],minWords:hasDefendStance?5:7,example:`Συμπερασματικά, ${defendChoice.toLocaleLowerCase('el-GR')} έχει ένα πλεονέκτημα που με εξυπηρετεί καθημερινά.`}
    ];
    const dailyExtras=[
      [['με γάλα βρώμης','χωρίς ζάχαρη'],['μέγεθος','εδώ ή σε πακέτο']],
      [['από ποιο σημείο','πόσο μακριά'],['ποια γραμμή','ποια στάση']],
      [['πότε ξεκίνησε','πόσο συχνά'],['πού ακριβώς','τι σε ανακουφίζει']],
      [['σε ποιο ράφι','τι μέγεθος'],['πού βρίσκεται','πώς είναι η συσκευασία']],
      [['ώρα αναχώρησης','ποια αποβάθρα'],['τιμή εισιτηρίου','ώρα άφιξης']]
    ][activeGameLevel-1];
    const dailyExamples=[
      ['Καλημέρα, θα ήθελα έναν καφέ με γάλα βρώμης, παρακαλώ.','Θα το ήθελα με γάλα βρώμης, παρακαλώ.','Άρα ο καφές είναι με γάλα βρώμης και χωρίς ζάχαρη, σωστά;'],
      ['Καλημέρα, θέλω να πάω στο μουσείο.','Από ποιο σημείο να ξεκινήσω και πόσο μακριά είναι;','Άρα στρίβω μετά την πλατεία, σωστά;'],
      ['Καλημέρα, έχω πονοκέφαλο και θέλω να το περιγράψω.','Πότε ξεκίνησε ο πονοκέφαλος και πόσο συχνά εμφανίζεται;','Μπορείτε να επαναλάβετε τι με ρωτήσατε;'],
      ['Καλημέρα, πού θα βρω τα επιθέματα;','Σε ποιο ράφι βρίσκονται και τι μέγεθος υπάρχει;','Άρα βρίσκονται στον δεύτερο διάδρομο, σωστά;'],
      ['Καλημέρα, θα ήθελα ένα εισιτήριο για την Πάτρα.','Ποια είναι η ώρα αναχώρησης και η αποβάθρα;','Άρα η αναχώρηση είναι στις έξι, σωστά;']
    ][activeGameLevel-1];
    const daily=[
      {prompt:'Ξεκίνα ευγενικά και πες τι ζητάς.',scene:d.scene,cards:d.options.map(x=>({label:'Τι χρειάζεσαι;',text:x})),groups:[[...d.options]],minWords:3,example:dailyExamples[0]},
      {prompt:'Πρόσθεσε μια χρήσιμη διευκρίνιση για το αίτημά σου.',scene:d.scene,cards:cards(dailyExtras[0].map(x=>['Διευκρίνιση',x])),groups:[[...dailyExtras.flat()]],example:dailyExamples[1]},
      {prompt:'Έλεγξε ότι συνεννοηθήκατε με ερώτηση ή επιβεβαίωση.',scene:'Ο συνομιλητής απάντησε. Βεβαιώσου ότι κατάλαβες σωστά.',cards:cards([['Ερώτηση','Μπορείτε να το επαναλάβετε;'],['Επιβεβαίωση','Άρα κατάλαβα σωστά ότι …;']]),groups:[['?','σωστα','επαναλαβετε','εννοειτε','αρα','καταλαβα']],example:dailyExamples[2]}
    ];
    const forbiddenCueSets=[
      [['ύφασμα','λαβή'],['όταν ο καιρός χαλάει','κακοκαιρία'],['πάνω από το κεφάλι','προστατεύει']],
      [['μικρό','μεταλλικό'],['μπαίνω στο σπίτι','είσοδος'],['εγκοπές','μηχανισμός']],
      [['μικρές τρίχες','λαβή'],['πρωί','βράδυ'],['καθαρίζει','στόμα']],
      [['δύο τροχοί','σκελετός'],['κινείται με τα πόδια','ισορροπία'],['μετακίνηση','άσκηση']],
      [['δοχείο','καπάκι'],['διατηρεί τη θερμοκρασία','για ώρες'],['μεταφέρεται','τσάντα']]
    ];
    const forbiddenLevelCues=forbiddenCueSets[activeGameLevel-1];
    const forbiddenExamples=[
      ['Έχει ύφασμα και λαβή.','Το χρησιμοποιώ όταν ο καιρός χαλάει.','Το κρατώ πάνω από το κεφάλι μου και με προστατεύει.'],
      ['Είναι μικρό και μεταλλικό.','Μπαίνω στο σπίτι με τη βοήθειά του.','Ταιριάζει σε έναν μηχανισμό με εγκοπές.'],
      ['Έχει μικρές τρίχες και μια λαβή.','Το χρησιμοποιώ το πρωί και το βράδυ.','Με βοηθά να καθαρίζω το στόμα.'],
      ['Έχει δύο τροχούς και έναν σκελετό.','Κινείται με τα πόδια και χρειάζεται ισορροπία.','Με βοηθά στη μετακίνηση και στην άσκηση.'],
      ['Είναι ένα δοχείο με καπάκι.','Διατηρεί τη θερμοκρασία για ώρες.','Το μεταφέρω στην τσάντα.']
    ];
    const forbiddenLevelExamples=forbiddenExamples[activeGameLevel-1];
    const forbidden=[
      {prompt:'Πες ένα ασφαλές στοιχείο για την εμφάνιση ή το υλικό.',scene:'Περιέγραψε το μυστικό αντικείμενο χωρίς να πεις το όνομά του.',cards:cards(forbiddenLevelCues[0].map(x=>['Χαρακτηριστικό',x])),groups:[[...forbiddenLevelCues[0]]],example:forbiddenLevelExamples[0]},
      {prompt:'Πες πότε το χρησιμοποιείς ή τι σε βοηθά να κάνεις.',scene:'Σκέψου την περίσταση και τη χρησιμότητά του.',cards:cards(forbiddenLevelCues[1].map(x=>['Χρήση',x])),groups:[[...forbiddenLevelCues[1]]],example:forbiddenLevelExamples[1]},
      {prompt:'Πρόσθεσε ακόμη ένα διαφορετικό χαρακτηριστικό ή αποτέλεσμα.',scene:'Μην επαναλάβεις το ίδιο στοιχείο· δοκίμασε μια διαφορετική περιγραφή.',cards:cards(forbiddenLevelCues[2].map(x=>['Επιπλέον στοιχείο',x])),groups:[[...forbiddenLevelCues[2]]],example:forbiddenLevelExamples[2]}
    ];
    const specs={journalist,grammar_companion:grammar,thinking_companion:thinking,emotion_island:emotion,defend_your_idea:defend,daily_life_simulator:daily,forbidden_word:forbidden};
    return {...(specs[c]?.[s]||{prompt:d.prompt,scene:d.scene,cards:[],groups:[],example:'Προσπάθησε ξανά με μία σαφή, σχετική πρόταση.'}),banned:c==='forbidden_word'?d.need:[]};
  }

  function renderGameStage(){
    const card=document.getElementById('game-task-card'),stageRow=document.getElementById('game-stage-progress'),title=document.getElementById('game-title'),label=document.getElementById('game-level-label');if(!activeGame||!card)return;
    const spec=gameStageSpec();title.textContent=activeGame.title;label.textContent=`Επίπεδο ${activeGameLevel} από ${activeGame.levels.length} · Φωνητική αποστολή`;renderLevelTrack();
    stageRow.hidden=false;stageRow.setAttribute('role','progressbar');stageRow.setAttribute('aria-label','Βήμα άσκησης');stageRow.setAttribute('aria-valuemin','1');stageRow.setAttribute('aria-valuemax','3');stageRow.setAttribute('aria-valuenow',String(gameStage+1));stageRow.setAttribute('aria-valuetext',`Βήμα ${gameStage+1} από 3`);
    stageRow.innerHTML=[0,1,2].map(i=>`<span class="game-stage-dot ${i<gameStage?'is-done':''} ${i===gameStage?'is-current':''}" aria-hidden="true"></span>`).join('');
    card.innerHTML=`<div class="game-prompt-visual" aria-hidden="true">${activeGame.icon}</div><h3 tabindex="-1">${spec.prompt}</h3><p>${spec.scene}</p><div class="game-correct-answer" id="game-correct-answer" hidden aria-live="polite"></div><button type="button" class="game-skip-btn" id="game-skip-question" aria-label="Παράλειψη ερώτησης. Το βήμα βαθμολογείται με μηδέν και μειώνονται τα αστέρια και οι πόντοι εμπειρίας." hidden>Παράλειψη ερώτησης · 0 βαθμοί</button>`;
    card.querySelector('#game-skip-question')?.addEventListener('click',skipCurrentQuestion);
    const transcript=document.getElementById('game-transcript');if(transcript.contentEditable!=='true')transcript.textContent=gameTranscript;
    document.getElementById('game-submit').disabled=!gameTranscript.trim();
  }

  function startGameLevel(level){if(gameRec){try{gameRec.stop()}catch(_){}}gameRec=null;activeGameLevel=level;gameLevelCompleted=false;gameStage=0;gameScores=[];gameRoundAnswers=[];skippedGameStages=0;gameCorrectionRaw='';gameCorrectionSuggested='';document.getElementById('game-correction').hidden=true;gameTranscript='';gameAttemptStart=Date.now();document.getElementById('game-feedback').textContent='';document.getElementById('game-transcript').textContent='';document.getElementById('game-transcript').contentEditable='false';document.getElementById('game-text-toggle').textContent='✏️ Επεξεργασία';document.getElementById('game-text-toggle').setAttribute('aria-pressed','false');document.getElementById('game-mic').textContent='🎙️ Μικρόφωνο';document.getElementById('game-mic').setAttribute('aria-pressed','false');document.getElementById('game-submit').disabled=true;renderGameStage()}
  const GAME_RULES = {
    forbidden: ['Περιέγραψε τον στόχο χωρίς να πεις το όνομά του.', 'Πρόσθεσε διαφορετικά χαρακτηριστικά ή εξήγησε πώς χρησιμοποιείται.', 'Απάντησε με τη φωνή σου ή επίλεξε «Επεξεργασία». Μετά από πρώτη αποτυχία μπορείς να παραλείψεις ερώτηση με μηδενικούς βαθμούς.'],
    journalist: ['Πες ποιος συμμετέχει και τι συνέβη.', 'Πρόσθεσε πού και πότε έγινε.', 'Ολοκλήρωσε το ρεπορτάζ με μία ακόμη σχετική λεπτομέρεια.'],
    grammar: ['Άκου ή διάβασε το ζητούμενο της πρότασης.', 'Πες μία ολοκληρωμένη πρόταση με σωστή σειρά και γραμματική.', 'Αν δυσκολευτείς, μπορείς να ξαναδοκιμάσεις ή να παραλείψεις μετά την πρώτη προσπάθεια.'],
    thinking: ['Πες την κύρια σκέψη σου με δικά σου λόγια.', 'Πρόσθεσε έναν λόγο ή ένα στοιχείο που τη διευκρινίζει.', 'Σύνδεσε τις ιδέες σου σε ένα σύντομο, καθαρό μήνυμα.'],
    emotion: ['Διάλεξε ή πες μια λέξη που ταιριάζει στο συναίσθημα.', 'Εξήγησε τι στο περιστατικό σε οδηγεί σε αυτή τη λέξη.', 'Πρόσθεσε τι θα μπορούσε να βοηθήσει στη συνέχεια.'],
    defend: ['Διάλεξε θέση για το ερώτημα.', 'Πες έναν λόγο που στηρίζει τη θέση σου.', 'Δώσε παράδειγμα και κλείσε με το βασικό σου συμπέρασμα.'],
    daily: ['Μίλησε στον χαρακτήρα της φανταστικής σκηνής.', 'Πες τι χρειάζεσαι με σαφή και ευγενικό τρόπο.', 'Απάντησε στη συνέχεια της συνομιλίας με μία ακόμη σχετική φράση.'],
  };
  let pendingGameStart = null;
  function launchGame(code, assignedLevel) {
    startGameLevel(assignedLevel == null ? getUnlockedLevel(activeGame.code) : Number(assignedLevel));
    showScreen('game');
    requestAnimationFrame(() => document.querySelector('#game-task-card h3')?.focus({ preventScroll: true }));
  }
  function startGame(code,assignedLevel=null){activeGame=GAME_CONFIG[code];if(!activeGame)return;if(code==='grammar'&&currentSubscription?.plan_code!=='premium'&&!['therapist_sponsored','clinic_sponsored'].includes(currentSubscription?.entitlement_source)){announceToOS('Το παιχνίδι «Σύντροφος Γραμματικής» είναι διαθέσιμο στην Προνομιακή συνδρομή.');return}const rulesKey=`verbloom_game_rules_seen_${localProfile.id||'guest'}_${code}`;if(!localStorage.getItem(rulesKey)){pendingGameStart={code,assignedLevel,rulesKey};document.getElementById('game-rules-title').textContent=`Πώς παίζεται: ${activeGame.title}`;document.getElementById('game-rules-intro').textContent='Θα κάνεις τρία σύντομα βήματα. Κάθε βήμα έχει διαφορετικό στόχο και μπορείς να απαντήσεις με τη φωνή ή με επεξεργασία κειμένου.';const list=document.getElementById('game-rules-list');list.replaceChildren(...(GAME_RULES[code]||GAME_RULES.thinking).map(text=>{const item=document.createElement('li');item.textContent=text;return item}));overlays.rules.hidden=false;openOverlay('rules');return}launchGame(code,assignedLevel);}
  document.getElementById('btn-game-rules-back')?.addEventListener('click',()=>{pendingGameStart=null;closeOverlays();});
  document.getElementById('btn-game-rules-start')?.addEventListener('click',()=>{if(!pendingGameStart)return;const {code,assignedLevel,rulesKey}=pendingGameStart;localStorage.setItem(rulesKey,'true');pendingGameStart=null;launchGame(code,assignedLevel);});
  const GAME_UI_KEYS={forbidden_word:'forbidden',journalist:'journalist',grammar_companion:'grammar',thinking_companion:'thinking',emotion_island:'emotion',defend_your_idea:'defend',daily_life_simulator:'daily'};
  const GAME_ICONS=Object.fromEntries(Object.values(GAME_CONFIG).map(game=>[game.code,game.icon]));
  function setAssignmentFeedback(id,message,isError=false){const el=document.getElementById(id);if(!el)return;el.textContent=message;el.dataset.state=isError?'error':'ok';el.hidden=!message;}
  function renderClientGameAssignments(){
    const notice=document.getElementById('game-assignment-notice'),items=document.getElementById('game-assignment-items');if(!notice||!items)return;
    notice.hidden=activeGameAssignments.length===0;items.replaceChildren();
    for(const assignment of activeGameAssignments){
      const row=document.createElement('article');row.className='assignment-item';
      const info=document.createElement('div');info.className='assignment-item-info';
      const title=document.createElement('strong');title.textContent=`${assignment.game_title} · Επίπεδο ${assignment.level_number}`;
      const meta=document.createElement('span');meta.textContent=`Από ${assignment.assigned_by_name} · ${assignment.status==='started'?'Σε εξέλιξη':'Νέα ανάθεση'}`;
      const button=document.createElement('button');button.type='button';button.className='assignment-play';button.textContent=assignment.status==='started'?'Συνέχισε':'Παίξε τώρα';button.setAttribute('aria-label',`${button.textContent}: ${assignment.game_title}, επίπεδο ${assignment.level_number}`);
      button.addEventListener('click',async()=>{button.disabled=true;try{await accountRequest(`/api/me/game-assignments/${encodeURIComponent(assignment.id)}/start`,{method:'POST'});const key=GAME_UI_KEYS[assignment.game_code];if(!key)throw new Error('Το παιχνίδι δεν είναι διαθέσιμο.');startGame(key,Number(assignment.level_number));}catch(error){setAssignmentFeedback('game-assignment-feedback',`Δεν ήταν δυνατή η έναρξη: ${error.message}`,true);button.disabled=false;}});
      info.append(title,meta);row.append(info,button);items.append(row);
    }
  }
  async function loadClientGameAssignments(){
    const notice=document.getElementById('game-assignment-notice');if(!notice)return;
    if(!authToken||!['learner','user'].includes(localProfile.account_role||localProfile.role)){notice.hidden=true;return;}
    try{activeGameAssignments=await accountRequest('/api/me/game-assignments');renderClientGameAssignments();}
    catch(_){activeGameAssignments=[];renderClientGameAssignments();}
  }
  function renderTherapistAssignments(clients,assignments){
    const select=document.getElementById('therapist-assignment-client'),items=document.getElementById('therapist-assignment-items');if(!select||!items)return;
    const selected=select.value;select.replaceChildren();
    if(!clients.length){const option=document.createElement('option');option.value='';option.textContent='Δεν υπάρχουν συνδεδεμένοι πελάτες';select.append(option);select.disabled=true;}
    else{select.disabled=false;const placeholder=document.createElement('option');placeholder.value='';placeholder.textContent='Επίλεξε πελάτη';select.append(placeholder);for(const client of clients){const option=document.createElement('option');option.value=client.client_user_id;option.textContent=client.display_name;select.append(option);}if(clients.some(c=>c.client_user_id===selected))select.value=selected;}
    items.replaceChildren();
    if(!assignments.length){const empty=document.createElement('p');empty.className='assignment-empty';empty.textContent='Δεν υπάρχουν αναθέσεις ακόμη.';items.append(empty);return;}
    for(const assignment of assignments){const row=document.createElement('article');row.className='assignment-item';const icon=document.createElement('span');icon.className='assignment-game-icon';icon.textContent=GAME_ICONS[assignment.game_code]||'🎮';icon.setAttribute('aria-hidden','true');const info=document.createElement('div');info.className='assignment-item-info';const title=document.createElement('strong');title.textContent=`${assignment.client_display_name} · ${assignment.game_title} · Επίπεδο ${assignment.level_number}`;const meta=document.createElement('span');meta.textContent=assignment.status==='completed'?'Ολοκληρώθηκε':assignment.status==='started'?'Σε εξέλιξη':'Ανατέθηκε';info.append(title,meta);row.append(icon,info);items.append(row);}
  }
  async function loadTherapistGameAssignments(){
    if(!authToken||!['therapist','org_admin'].includes(localProfile.account_role))return;
    try{const [clients,assignments]=await Promise.all([accountRequest('/api/me/therapist/clients'),accountRequest('/api/me/therapist/assignments')]);renderTherapistAssignments(clients,assignments);}
    catch(error){setAssignmentFeedback('therapist-assignment-feedback',`Δεν ήταν δυνατή η φόρτωση: ${error.message}`,true);}
  }
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&authToken&&['learner','user'].includes(localProfile.account_role||localProfile.role))loadClientGameAssignments();});
  window.setInterval(()=>{if(document.visibilityState==='visible'&&authToken&&['learner','user'].includes(localProfile.account_role||localProfile.role))loadClientGameAssignments();},30000);
  document.getElementById('btn-therapist-create-assignment')?.addEventListener('click',async()=>{
    const client=document.getElementById('therapist-assignment-client'),game=document.getElementById('therapist-assignment-game'),level=document.getElementById('therapist-assignment-level'),button=document.getElementById('btn-therapist-create-assignment');
    if(!client?.value){setAssignmentFeedback('therapist-assignment-feedback','Επίλεξε πρώτα πελάτη.',true);return;}
    button.disabled=true;setAssignmentFeedback('therapist-assignment-feedback','Αποθήκευση ανάθεσης…');
    try{await accountRequest('/api/me/therapist/assignments',{method:'POST',body:{client_user_id:client.value,game_code:game.value,level_number:Number(level.value)}});setAssignmentFeedback('therapist-assignment-feedback','Το παιχνίδι ανατέθηκε. Θα εμφανιστεί στον πελάτη στην αρχική οθόνη.');await loadTherapistGameAssignments();}
    catch(error){setAssignmentFeedback('therapist-assignment-feedback',`Η ανάθεση απέτυχε: ${error.message}`,true);}
    finally{button.disabled=false;}
  });

  document.querySelectorAll('[data-game-id]').forEach(card=>card.addEventListener('click',()=>startGame(card.dataset.gameId)));
  document.getElementById('btn-game-back')?.addEventListener('click',()=>{if(gameRec){try{gameRec.stop()}catch(_){}}showScreen('hub');loadGameProgress();loadClientGameAssignments()});
  document.getElementById('game-text-toggle')?.addEventListener('click',()=>{const transcript=document.getElementById('game-transcript'),button=document.getElementById('game-text-toggle'),editing=transcript.contentEditable==='true';if(!editing&&!gameTranscript)transcript.textContent='';transcript.contentEditable=String(!editing);transcript.setAttribute('role',editing?'status':'textbox');transcript.setAttribute('aria-label',editing?'Απομαγνητοφώνηση απάντησης':'Επεξεργασία απομαγνητοφώνησης απάντησης');transcript.setAttribute('aria-live',editing?'polite':'off');transcript.setAttribute('aria-multiline',String(!editing));if(editing)transcript.removeAttribute('tabindex');else transcript.setAttribute('tabindex','0');button.textContent=editing?'✏️ Επεξεργασία':'✓ Τέλος επεξεργασίας';button.setAttribute('aria-pressed',String(!editing));if(!editing){transcript.focus();const selection=window.getSelection(),range=document.createRange();range.selectNodeContents(transcript);range.collapse(false);selection.removeAllRanges();selection.addRange(range)}});
  let gameCorrectionRaw='',gameCorrectionSuggested='';
  document.getElementById('game-use-correction')?.addEventListener('click',()=>setGameTranscript(gameCorrectionSuggested));
  document.getElementById('game-keep-original')?.addEventListener('click',()=>setGameTranscript(gameCorrectionRaw));
  function setGameTranscript(text){gameTranscript=text.trim();document.getElementById('game-transcript').textContent=gameTranscript;document.getElementById('game-submit').disabled=!gameTranscript;}
  document.getElementById('game-mic')?.addEventListener('click',()=>{
    const Rec=window.SpeechRecognition||window.webkitSpeechRecognition;if(!Rec){document.getElementById('game-feedback').textContent='Η αναγνώριση φωνής δεν υποστηρίζεται εδώ. Χρησιμοποίησε «Επεξεργασία».';return}
    try{gameRec=new Rec();if(!('processLocally' in gameRec)){document.getElementById('game-feedback').textContent='Η φωνητική αναγνώριση εκτός σύνδεσης δεν υποστηρίζεται σε αυτόν τον browser. Χρησιμοποίησε «Επεξεργασία».';return}gameRec.processLocally=true;gameRec.lang='el-GR';gameRec.interimResults=false;gameRec.continuous=false;document.getElementById('game-mic').textContent='🔴 Ακούω…';gameRec.onresult=async e=>{const raw=e.results[0]?.[0]?.transcript?.trim()||'';if(!raw)return;setGameTranscript(raw);const box=document.getElementById('game-correction');box.hidden=false;document.getElementById('game-correction-raw').textContent=raw;document.getElementById('game-correction-suggested').textContent='Εξετάζω την απομαγνητοφώνηση…';const d=gameLevelData(activeGame,activeGameLevel);const corrected=await correctSpokenTranscript(raw,`${activeGame.title}. ${d.prompt}`,Array.from(document.querySelectorAll('#game-task-card .game-option')).map(b=>b.textContent.trim()));gameCorrectionRaw=raw;gameCorrectionSuggested=corrected;document.getElementById('game-correction-suggested').textContent=corrected;document.getElementById('game-use-correction').hidden=corrected===raw};gameRec.onerror=()=>{document.getElementById('game-feedback').textContent='Δεν λειτούργησε το μικρόφωνο. Έλεγξε την άδεια ή χρησιμοποίησε πληκτρολόγιο.'};gameRec.onend=()=>{document.getElementById('game-mic').textContent='🎙️ Μικρόφωνο'};gameRec.start()}catch(_){document.getElementById('game-feedback').textContent='Δεν ήταν δυνατό να ξεκινήσει το μικρόφωνο.'}
  });
  const gameMicControl=document.getElementById('game-mic');let gameMicWasListening=false;
  if(gameMicControl)new MutationObserver(()=>{const listening=gameMicControl.textContent.includes('Ακούω'),feedback=document.getElementById('game-feedback');gameMicControl.setAttribute('aria-pressed',String(listening));if(listening){gameMicWasListening=true;feedback.textContent='Το μικρόφωνο ακούει.'}else if(gameMicWasListening){gameMicWasListening=false;if(feedback.textContent==='Το μικρόφωνο ακούει.')feedback.textContent='Η ακρόαση ολοκληρώθηκε.'}}).observe(gameMicControl,{subtree:true,childList:true,characterData:true});
  document.getElementById('game-transcript')?.addEventListener('input',e=>{if(e.currentTarget.contentEditable==='true'){gameTranscript=e.currentTarget.textContent.trim();document.getElementById('game-submit').disabled=!gameTranscript}});
  function assessGameAnswer(text){
    const norm=gameNormalize(text),spec=gameStageSpec(),words=norm.split(/\s+/).filter(Boolean);
    const contains=(value)=>{const tokens=gameNormalize(value).split(/[^\p{L}\p{N}]+/u).filter(Boolean);if(!tokens.length)return false;const meaningful=tokens.filter(token=>token.length>=4);if(meaningful.length)return meaningful.every(token=>norm.includes(token));const answerWords=norm.split(/[^\p{L}\p{N}]+/u);return tokens.some(token=>answerWords.includes(token))};
    let correct=spec.groups.every(group=>group.some(contains));
    if(spec.minWords&&words.length<spec.minWords)correct=false;
    if(spec.banned?.some(contains))correct=false;
    if(activeGame.code==='grammar_companion'&&gameStage===1&&!/(γιατι|επειδη|δειχνει|σημαινει|γι.{0,2}αυτο|αρα|οποτε)/.test(norm))correct=false;
    if(activeGame.code==='defend_your_idea'&&gameStage>0){const options=gameLevelData(activeGame,activeGameLevel).options;const prior=gameRoundAnswers.find(answer=>options.some(value=>gameNormalize(answer).includes(gameNormalize(value))))||'';const stance=options.find(value=>gameNormalize(prior).includes(gameNormalize(value)));if(stance){if(!contains(stance))correct=false;}else if(!options.some(contains))correct=false;}
    const score=Math.max(0,Math.min(100,58+Math.min(30,Math.max(0,words.length-3)*5)+(/[.!?]/.test(text)?12:0)));
    return {correct,score,example:spec.example||'Προσπάθησε ξανά με μία σύντομη και σχετική πρόταση.'};
  }

  async function submitGameStage(){
    const text=gameTranscript.trim();if(!text)return;const assessment=assessGameAnswer(text);const feedback=document.getElementById('game-feedback'),answer=document.getElementById('game-correct-answer'),skip=document.getElementById('game-skip-question');if(!assessment.correct){feedback.textContent='Αυτή η απάντηση δεν καλύπτει ακόμη το ζητούμενο. Δοκίμασε ξανά.';answer.textContent=`Ενδεικτική σωστή απάντηση: ${assessment.example}`;answer.hidden=false;if(skip){skip.hidden=false;skip.disabled=gameStage===2&&skippedGameStages>=2;if(skip.disabled){skip.textContent='Απάντησε για να ολοκληρώσεις';feedback.textContent='Για να ολοκληρώσεις το επίπεδο, χρειάζεται να απαντήσεις σε τουλάχιστον μία ερώτηση.';}}return}answer.hidden=true;if(skip)skip.hidden=true;feedback.textContent='';gameScores.push(assessment.score);gameRoundAnswers.push(text);if(advanceGameStage(assessment.score>=55?'Ωραία απάντηση! Το επόμενο βήμα έχει νέο στόχο.':'Καλή προσπάθεια! Περνάμε σε διαφορετικό σημείο της άσκησης.'))return;await completeGameLevel();
  }

  function advanceGameStage(message){
    if(gameStage>=2)return false;
    gameStage++;gameTranscript='';document.getElementById('game-transcript').textContent='';document.getElementById('game-transcript').contentEditable='false';document.getElementById('game-transcript').setAttribute('role','status');document.getElementById('game-text-toggle').textContent='✏️ Επεξεργασία';document.getElementById('game-text-toggle').setAttribute('aria-pressed','false');document.getElementById('game-correction').hidden=true;document.getElementById('game-feedback').textContent=message;document.getElementById('game-task-card').classList.add('is-transitioning');setTimeout(()=>{renderGameStage();document.getElementById('game-task-card').classList.remove('is-transitioning');document.querySelector('.game-body')?.scrollTo({top:0,behavior:'smooth'});document.querySelector('#game-task-card h3')?.focus({preventScroll:true})},260);return true;
  }

  async function skipCurrentQuestion(event){
    const button=event?.currentTarget||document.getElementById('game-skip-question');if(!button||button.hidden||button.disabled)return;
    if(gameStage===2&&skippedGameStages>=2){button.hidden=true;document.getElementById('game-feedback').textContent='Για να ολοκληρώσεις το επίπεδο, χρειάζεται να απαντήσεις σε τουλάχιστον μία ερώτηση. Δοκίμασε ξανά.';return;}
    button.disabled=true;skippedGameStages++;gameScores.push(0);gameRoundAnswers.push('');gameTranscript='';document.getElementById('game-correction').hidden=true;document.getElementById('game-transcript').textContent='';document.getElementById('game-transcript').contentEditable='false';document.getElementById('game-text-toggle').textContent='✏️ Επεξεργασία';
    const penalty='Η ερώτηση παραλείφθηκε με 0 βαθμούς. Αυτό μειώνει τη συνολική βαθμολογία, τα αστέρια και τους πόντους εμπειρίας.';
    if(advanceGameStage(penalty))return;
    document.getElementById('game-feedback').textContent=penalty;await completeGameLevel();
  }

  async function completeGameLevel(){
    if(gameLevelCompleted)return;
    gameLevelCompleted=true;
    document.getElementById('game-submit').disabled=true;
    gameTranscript='';
    const transcript=document.getElementById('game-transcript');transcript.textContent='';transcript.contentEditable='false';transcript.setAttribute('role','status');transcript.setAttribute('aria-live','polite');transcript.removeAttribute('tabindex');document.getElementById('game-text-toggle').textContent='✏️ Επεξεργασία';document.getElementById('game-text-toggle').setAttribute('aria-pressed','false');
    const avg=Math.round(gameScores.reduce((a,b)=>a+b,0)/3);
    const seconds=Math.max(1,Math.round((Date.now()-gameAttemptStart)/1000));let result={stars:Math.min(5,Math.floor(avg/20)),xp_awarded:0},savedLocally=false;
    try{if(authToken)result=await accountRequest('/api/me/games/complete-level',{method:'POST',body:{game_code:activeGame.code,level_number:activeGameLevel,score:avg,duration_seconds:seconds,idempotency_key:crypto.randomUUID()}});else{const g=gameProgress.games[activeGame.code]||{unlocked_level:1,levels:{}};const prev=g.levels[activeGameLevel]?.best_stars||0;result.stars=Math.min(5,Math.floor(avg/20));result.xp_awarded=Math.max(0,result.stars-prev)*5;g.levels[activeGameLevel]={best_stars:Math.max(prev,result.stars),best_score:Math.max(g.levels[activeGameLevel]?.best_score||0,avg)};g.unlocked_level=Math.min(activeGame.levels.length,Math.max(g.unlocked_level,activeGameLevel+1));gameProgress.games[activeGame.code]=g;gameProgress.total_xp=(gameProgress.total_xp||0)+result.xp_awarded;saveGameLocal()} }
    catch(e){const g=gameProgress.games[activeGame.code]||{unlocked_level:1,levels:{}};const prev=g.levels[activeGameLevel]?.best_stars||0;result.stars=Math.min(5,Math.floor(avg/20));result.xp_awarded=Math.max(0,result.stars-prev)*5;g.levels[activeGameLevel]={best_stars:Math.max(prev,result.stars),best_score:Math.max(g.levels[activeGameLevel]?.best_score||0,avg)};g.unlocked_level=Math.min(activeGame.levels.length,Math.max(g.unlocked_level,activeGameLevel+1));gameProgress.games[activeGame.code]=g;gameProgress.total_xp=(gameProgress.total_xp||0)+result.xp_awarded;saveGameLocal();savedLocally=true}
    await loadGameProgress();await loadClientGameAssignments();const stars='★'.repeat(result.stars)+'☆'.repeat(5-result.stars);const unlocked=getUnlockedLevel(activeGame.code)>activeGameLevel;
    document.getElementById('game-task-card').innerHTML=`<div class="game-prompt-visual" aria-hidden="true">${activeGame.icon}</div><h3 tabindex="-1">Αποστολή ολοκληρώθηκε!</h3><div class="game-stars" role="img" aria-label="Βαθμολογία: ${result.stars} από 5 αστέρια">${stars}</div><p>Κέρδισες <strong>${result.xp_awarded||0} πόντους</strong>. ${avg>=75?'Εξαιρετική έκφραση!':'Καλή προσπάθεια — μπορείς να ξαναπαίξεις για περισσότερα αστέρια.'}</p><div class="game-progress-card">${unlocked?`Το επίπεδο ${Math.min(5,activeGameLevel+1)} ξεκλειδώθηκε!`:'Έχεις ολοκληρώσει όλα τα διαθέσιμα επίπεδα.'}<br><button type="button" id="game-next-level">${unlocked&&activeGameLevel<5?'Επόμενο επίπεδο':'Ξαναπαίξε'}</button><button type="button" id="game-replay-level">Επανάληψη</button></div>`;
    document.getElementById('game-feedback').textContent=`Το επίπεδο ολοκληρώθηκε. ${result.stars} από 5 αστέρια και ${result.xp_awarded||0} πόντοι εμπειρίας.${savedLocally?' Η πρόοδος αποθηκεύτηκε σε αυτή τη συσκευή.':''}`;document.getElementById('game-stage-progress').innerHTML='';document.getElementById('game-stage-progress').hidden=true;renderLevelTrack();requestAnimationFrame(()=>document.querySelector('#game-task-card h3')?.focus({preventScroll:true}));
    document.getElementById('game-next-level')?.addEventListener('click',()=>startGameLevel(unlocked&&activeGameLevel<5?activeGameLevel+1:activeGameLevel));document.getElementById('game-replay-level')?.addEventListener('click',()=>startGameLevel(activeGameLevel));
    announceToOS(`Ολοκλήρωσες το επίπεδο με ${result.stars} αστέρια και κέρδισες ${result.xp_awarded||0} εμπειρία.`);
  }
  document.getElementById('game-submit')?.addEventListener('click',submitGameStage);
  loadGameProgress();

  fetch('/api/local-report')
    .then((response) => response.ok ? response.json() : Promise.reject(new Error('Δεν ήταν διαθέσιμη η αναφορά')))
    .then(updateLocalProgress)
    .catch(() => {});

  document.querySelectorAll('.minigame-row-card[data-minigame-target]').forEach((card) => {
    card.addEventListener('click', () => {
      const target = card.dataset.minigameTarget;
      if (!target) return;
      showScreen(target);
      const screen = target === 'mgForbidden' ? screens.mgForbidden
        : target === 'mgDefend' ? screens.mgDefend
          : target === 'mgSimulator' ? screens.mgSimulator : null;
      const thread = screen?.querySelector('.mg-thread');
      if (screen && thread) clearConversation(screen, thread);
    });
  });

  ['btn-mg-forbidden-back', 'btn-mg-defend-back', 'btn-mg-simulator-back'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => showScreen('hub'));
  });

  // --- Φωνητική Επαφή & Υπότιτλοι ---
  let conversationRecognition = null;
  let conversationVoiceMuted = false;
  let conversationRawTranscript = '';

  function startConversationVoice() {
    if (!SpeechRec) {
      const state = document.querySelector('.voice-prompt-state');
      if (state) state.textContent = 'Η υπαγόρευση δεν υποστηρίζεται από αυτόν τον browser.';
      return;
    }
    const activeScreen = Object.values(screens).find((screen) => screen?.classList.contains('is-active'));
    const composer = activeScreen?.querySelector('.chat-composer');
    const input = composer?.querySelector('.composer-input');
    if (!input || !composer?.querySelector('.send-btn')) return;

    conversationVoiceMuted = false;
    const state = document.querySelector('.voice-prompt-state');
    const rec = new SpeechRec();
    conversationRecognition = rec;
    if (!('processLocally' in rec)) {
      if (state) state.textContent = 'Η εκτός σύνδεσης υπαγόρευση δεν υποστηρίζεται σε αυτόν τον browser. Μπορείς να γράψεις το μήνυμα.';
      conversationRecognition = null;
      return;
    }
    rec.processLocally = true;
    rec.lang = 'el-GR';
    rec.interimResults = true;
    rec.continuous = false;
    const transcript = document.querySelector('#voice-subtitles-box .voice-transcript-preview');
    let dictatedText = '';
    if (state) state.textContent = 'Ακούω… μίλησε τώρα';
    rec.onresult = (event) => {
      const result = event.results[event.results.length - 1];
      const text = result?.[0]?.transcript?.trim() || '';
      if (transcript && text) transcript.textContent = `«${text}»`;
      if (result?.isFinal && text) dictatedText = text;
    };
    rec.onerror = () => {
      if (state) state.textContent = 'Δεν έγινε πρόσβαση στο μικρόφωνο. Έλεγξε την άδεια του browser.';
    };
    rec.onend = () => {
      if (conversationRecognition !== rec) return;
      conversationRecognition = null;
      if (state) state.textContent = 'Η ηχογράφηση ολοκληρώθηκε.';
      if (!conversationVoiceMuted && dictatedText) {
        const raw = dictatedText;
        conversationRawTranscript = raw;
        const note = document.getElementById('chat-speech-correction');
        const noteText = document.getElementById('chat-speech-correction-text');
        const keepRaw = document.getElementById('btn-chat-use-raw');
        const useCorrection = document.getElementById('btn-chat-use-correction');
        const topic = CHAT_TOPICS[activeChatTopic];
        input.value = raw;
        closeOverlays();
        if (note) note.hidden = false;
        if (noteText) noteText.textContent = `Απομαγνητοφώνηση: «${raw}». Έλεγξέ την πριν από την αποστολή.`;
        if (keepRaw) keepRaw.hidden = true;
        if (useCorrection) useCorrection.hidden = true;
        correctSpokenTranscript(raw, `${topic?.title || ''}. ${topic?.opening || ''}`).then((corrected) => {
          if (corrected !== raw) {
            if (noteText) noteText.textContent = `Ακούστηκε: «${raw}» · Πρόταση: «${corrected}». Έλεγξε το κείμενο πριν από την αποστολή.`;
            if (keepRaw) keepRaw.hidden = false;
            if (useCorrection) {
              useCorrection.hidden = false;
              useCorrection.onclick = () => { input.value = corrected; if (note) note.hidden = true; input.focus(); };
            }
          }
          input.focus();
        });
      }
    };
    try {
      rec.start();
    } catch (_) {
      conversationRecognition = null;
      if (state) state.textContent = 'Δεν ήταν δυνατή η εκκίνηση του μικροφώνου.';
    }
  }

  const closeVoiceOverlay = () => {
    if (conversationRecognition) {
      conversationVoiceMuted = false;
      conversationRecognition.stop();
    }
    closeOverlays();
    syncNavigation('chat');
    if (blindMode) {
      setTimeout(() => announceToOS(`Έκλεισε η φωνητική επαφή. ${describeCurrentView()}`), 60);
    }
  };

  document.getElementById('btn-chat-use-raw')?.addEventListener('click', () => {
    const input = document.querySelector('#screen-chat .chat-composer .composer-input');
    if (input) input.value = conversationRawTranscript;
    const note = document.getElementById('chat-speech-correction');
    if (note) note.hidden = true;
    input?.focus();
  });

  document.getElementById('btn-open-voice')?.addEventListener('click', () => {
    openOverlay('voice');
    startConversationVoice();
  });
  document.getElementById('btn-close-voice')?.addEventListener('click', closeVoiceOverlay);
  document.getElementById('btn-close-voice-top')?.addEventListener('click', closeVoiceOverlay);

  document.getElementById('btn-toggle-subtitles')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const subtitlesBox = document.getElementById('voice-subtitles-box');
    const isEnabled = btn.classList.toggle('is-active');
    btn.setAttribute('aria-pressed', String(isEnabled));
    subtitlesBox?.classList.toggle('is-hidden', !isEnabled);
    if (blindMode) {
      announceToOS(`Οι υπότιτλοι ${isEnabled ? 'ενεργοποιήθηκαν' : 'απενεργοποιήθηκαν'}.`);
    }
  });

  document.getElementById('btn-voice-mute')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const muted = btn.classList.toggle('is-active');
    btn.setAttribute('aria-pressed', String(muted));
    conversationVoiceMuted = muted;
    if (muted && conversationRecognition) {
      const rec = conversationRecognition;
      conversationRecognition = null;
      rec.stop();
      const state = document.querySelector('.voice-prompt-state');
      if (state) state.textContent = 'Μικρόφωνο σε σίγαση.';
    } else if (!muted && overlays.voice?.classList.contains('is-open')) {
      startConversationVoice();
    }
    if (blindMode) {
      announceToOS(muted ? 'Μικρόφωνο σε σίγαση.' : 'Μικρόφωνο ενεργό.');
    }
  });

  // --- Ρυθμίσεις (άνοιγμα από συνομιλία, Hub ή Λογοθεραπευτή) ---
  ['btn-open-settings', 'btn-hub-settings', 'btn-therapist-settings'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', () => {
      openOverlay('settings');
      refreshSubscription();
    });
  });

  const closeSettings = () => {
    closeOverlays();
    const activeScreen = Object.entries(screens).find(([, el]) => el?.classList.contains('is-active'))?.[0] || 'chat';
    syncNavigation(activeScreen);
    if (blindMode) {
      setTimeout(() => announceToOS(`Έκλεισαν οι ρυθμίσεις. ${describeCurrentView()}`), 60);
    }
  };

  document.getElementById('btn-close-settings')?.addEventListener('click', closeSettings);
  document.getElementById('btn-close-settings-profile')?.addEventListener('click', closeSettings);
  document.getElementById('settings-backdrop')?.addEventListener('click', closeSettings);

  document.getElementById('btn-open-user-info')?.addEventListener('click', () => showSettingsSubView('profile'));
  document.getElementById('btn-back-to-settings')?.addEventListener('click', () => showSettingsSubView('main'));

  document.querySelectorAll('[data-training-setting]').forEach((button) => {
    if (button instanceof HTMLSelectElement) {
      button.addEventListener('change', () => {
        const key = button.dataset.trainingSetting;
        const option = TRAINING_SETTING_OPTIONS[key]?.find((item) => String(item.value) === button.value);
        if (!option) return;
        trainingSettings[key] = option.value;
        localStorage.setItem(TRAINING_SETTINGS_KEY, JSON.stringify(trainingSettings));
        renderTrainingSettings();
      });
      return;
    }
    button.addEventListener('click', () => {
      const key = button.dataset.trainingSetting;
      const options = TRAINING_SETTING_OPTIONS[key];
      if (!options) return;
      const currentIndex = options.findIndex((item) => item.value === trainingSettings[key]);
      trainingSettings[key] = options[(currentIndex + 1) % options.length].value;
      localStorage.setItem(TRAINING_SETTINGS_KEY, JSON.stringify(trainingSettings));
      renderTrainingSettings();
    });
  });
  renderTrainingSettings();
  document.getElementById('btn-settings-hub')?.addEventListener('click', () => showScreen('hub'));
  document.getElementById('btn-settings-quiz')?.addEventListener('click', () => showScreen('quiz'));
  document.getElementById('btn-settings-dashboard')?.addEventListener('click', () => showScreen('therapist'));
  document.getElementById('btn-subscription-upgrade')?.addEventListener('click', () => {
    const checkout = document.getElementById('subscription-checkout');
    if (checkout) checkout.hidden = false;
    subscriptionFeedback('');
  });
  document.getElementById('btn-subscription-payment')?.addEventListener('click', () => {
    const checkout = document.getElementById('subscription-checkout');
    if (checkout) checkout.hidden = !checkout.hidden;
    subscriptionFeedback('');
  });
  document.getElementById('btn-subscription-payment-close')?.addEventListener('click', () => {
    const checkout = document.getElementById('subscription-checkout');
    if (checkout) checkout.hidden = true;
  });
  document.getElementById('btn-subscription-free')?.addEventListener('click', async () => {
    try {
      const result = await accountRequest('/api/me/subscription', { method: 'PUT', body: { plan_code: 'free' } });
      renderSubscription(result);
      subscriptionFeedback('Το πλάνο ενημερώθηκε.');
    } catch (error) { subscriptionFeedback(error.message, true); }
  });
  ['btn-settings-logout', 'btn-settings-logout-professional'].forEach((id) => {
    document.getElementById(id)?.addEventListener('click', async () => {
    try { if (authToken) await accountRequest('/api/auth/logout', { method: 'POST' }); } catch (_) {}
    authToken = null;
    localProfile = {};
    localStorage.removeItem('noema_local_profile');
    authPassword.value = '';
    authMessage('');
    setAuthMode('login');
    showScreen('auth');
    });
  });

  // --- Οπτικές επιλογές (Segmented, αξιολόγηση, Κουτάκια, Θέση, Πόλη, Φίλτρα & Καρτέλες Ασθενών) ---
  document.querySelectorAll('.segmented-btn, .filter-pill, .stance-pill, .city-place-chip').forEach((btn) => {
    btn.addEventListener('click', () => {
      btn.parentElement.querySelectorAll('.is-selected').forEach((b) => { b.classList.remove('is-selected'); b.setAttribute('aria-pressed', 'false'); });
      btn.classList.add('is-selected');
      btn.setAttribute('aria-pressed', 'true');
    });
  });

  document.querySelectorAll('.quiz-option-card').forEach((card) => {
    card.addEventListener('click', () => {
      card.parentElement.querySelectorAll('.quiz-option-card').forEach((c) => c.classList.remove('is-selected'));
      card.classList.add('is-selected');
    });
  });

  document.querySelectorAll('.choice-box, .choice-pill-box').forEach((box) => {
    box.addEventListener('click', () => {
      if (box.hasAttribute('data-chat-topic')) return;
      box.parentElement.querySelectorAll('.is-selected').forEach((el) => el.classList.remove('is-selected'));
      box.classList.add('is-selected');
      const screen = box.closest('.screen');
      if (screen && modeByScreen[screen.id]) {
        const text = box.querySelector('.choice-box-title, .choice-box-sub, .pill-box-text')?.textContent?.trim();
        const composer = screen.querySelector('.chat-composer');
        const input = composer?.querySelector('.composer-input');
        if (text && input) {
          input.value = text;
          composer.querySelector('.send-btn')?.click();
        }
      }
    });
  });

  document.querySelectorAll('#screen-mg-simulator .city-place-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      const key = Object.keys(simulatorPlaces).find((label) => chip.textContent.trim().includes(simulatorPlaces[label].place));
      if (!key) return;
      const scenario = simulatorPlaces[key];
      const role = document.querySelector('#screen-mg-simulator .role-badge-pill');
      const mission = document.querySelector('#screen-mg-simulator .mission-text');
      if (role) role.textContent = `Χαρακτήρας ΤΝ: ${scenario.role}`;
      if (mission) mission.innerHTML = `<strong>Στόχος:</strong> ${scenario.mission}`;
      const thread = document.querySelector('#screen-mg-simulator .mg-thread');
      if (thread) clearConversation(screens.mgSimulator, thread);
    });
  });

  const therapistSearch = document.querySelector('#screen-therapist .therapist-search-input');
  const therapistFilters = document.querySelectorAll('#screen-therapist .filter-pill');
  const filterTherapistCards = () => {
    const query = normalizeGreek(therapistSearch?.value || '');
    const filter = normalizeGreek(document.querySelector('#screen-therapist .filter-pill.is-selected')?.textContent || 'ολους');
    document.querySelectorAll('#screen-therapist .patient-card').forEach((card) => {
      const name = normalizeGreek(card.querySelector('.patient-name')?.textContent || '');
      const completed = Number(card.dataset.completed || 0);
      const sessions = Number(card.dataset.sessions || 0);
      const matchesFilter = filter.includes('ολοκληρω')
        ? completed > 0
        : filter.includes('σε εξελιξη') ? sessions > completed : true;
      card.hidden = !(name.includes(query) && matchesFilter);
    });
  };
  therapistSearch?.addEventListener('input', filterTherapistCards);
  therapistFilters.forEach((filter) => filter.addEventListener('click', filterTherapistCards));

  document.querySelector('#screen-therapist .patients-list')?.addEventListener('click', (event) => {
    const summary = event.target.closest('.patient-summary-btn');
    summary?.closest('.patient-card')?.classList.toggle('is-expanded');
  });

  // --- Εναλλαγή εβδομαδιαίων / μηνιαίων δεδομένων τοπική ΤΝ ---
  document.querySelectorAll('.chart-pill[data-user-range]').forEach((pill) => {
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      document.querySelectorAll('.chart-pill[data-user-range]').forEach((p) => p.classList.remove('is-selected'));
      pill.classList.add('is-selected');
      document.querySelectorAll('.chart-pill[data-user-range]').forEach((p) => p.setAttribute('aria-pressed', String(p === pill)));
      drawLocalProgressChart(pill.dataset.userRange);

      const userCard = document.getElementById('user-progress-card');
      const noteEl = document.getElementById('user-chart-analysis');
      if (userCard && noteEl && !noteEl.hidden) {
        noteEl.textContent = getChartAnalysisText(userCard);
      }
    });
  });

  if (!localProfile.login_name) {
    localProfile = {};
    localStorage.removeItem('noema_local_profile');
  }
  const initialRole = localProfile.role === 'therapist' ? 'therapist' : 'user';
  selectedRole = initialRole;
  syncProfileRoleDisplay();
  showScreen('auth');
  fetch('/api/local-report')
    .then((response) => response.ok ? response.json() : null)
    .then((report) => updateLocalProgress(report))
    .catch(() => {});
  setBlindMode(blindMode, { announce: false });
});





