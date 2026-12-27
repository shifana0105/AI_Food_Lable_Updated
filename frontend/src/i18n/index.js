import { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import en from './translations/en';
import ta from './translations/ta';
import hi from './translations/hi';
import ml from './translations/ml';
import te from './translations/te';
import kn from './translations/kn';

// The six supported interface languages. `nativeLabel` is what the
// language picker shows, so a user can always find their own language
// even when the app is currently in another one. The backend keeps its
// own code-to-name map for the NutriBot prompt.
export const LANGUAGES = [
  { code: 'en', nativeLabel: 'English' },
  { code: 'ta', nativeLabel: 'தமிழ்' },
  { code: 'hi', nativeLabel: 'हिन्दी' },
  { code: 'ml', nativeLabel: 'മലയാളം' },
  { code: 'te', nativeLabel: 'తెలుగు' },
  { code: 'kn', nativeLabel: 'ಕನ್ನಡ' },
];

const TRANSLATIONS = { en, ta, hi, ml, te, kn };

const LANGUAGE_KEY = 'nutriscan_language';
const PREFS_KEY = 'nutriscan_prefs';

// Module-level copy of the active language, so plain (non-React)
// modules — the personalization engine, error helpers — can translate
// too. The provider keeps it in sync with the saved choice.
let activeLanguage = 'en';

/**
 * Pure translate function usable outside React components.
 * Falls back to English, then to the key itself, so the UI never shows
 * `undefined` for a missing entry.
 */
export function translate(language, key, vars) {
  const table = TRANSLATIONS[language] || en;
  let text = table[key];
  if (text == null) text = en[key];
  if (text == null) return key;
  if (vars) {
    Object.keys(vars).forEach((name) => {
      text = text.split(`{${name}}`).join(String(vars[name]));
    });
  }
  return text;
}

/** Translate with the language currently selected in the app. */
export function tGlobal(key, vars) {
  return translate(activeLanguage, key, vars);
}

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  // English is the default for new users; a saved choice is loaded on
  // launch (before that, English renders, then switches once loaded).
  const [language, setLanguageState] = useState('en');
  // Saved choice has been read from storage. Until then the app shows the
  // splash screen, so no screen is ever rendered in a wrong language.
  const [languageLoaded, setLanguageLoaded] = useState(false);
  // A user with no saved choice is a first-time user: AppNavigator shows
  // the language picker before Login / Register instead of English ones.
  const [hasSelectedLanguage, setHasSelectedLanguage] = useState(false);

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(LANGUAGE_KEY)
      .then((saved) => {
        if (!mounted) return;
        if (saved && TRANSLATIONS[saved]) {
          activeLanguage = saved;
          setLanguageState(saved);
          setHasSelectedLanguage(true);
        }
        setLanguageLoaded(true);
      })
      .catch(() => {
        if (mounted) setLanguageLoaded(true);
      });
    return () => { mounted = false; };
  }, []);

  const setLanguage = useCallback(async (code) => {
    if (!TRANSLATIONS[code]) return;
    activeLanguage = code;
    setLanguageState(code);
    setHasSelectedLanguage(true);
    try {
      await AsyncStorage.setItem(LANGUAGE_KEY, code);
      // Also mirrored into the existing preferences record, so the
      // language lives with the user's other settings and survives
      // logout/login (logout only clears the token and user cache).
      const raw = await AsyncStorage.getItem(PREFS_KEY);
      const prefs = raw ? JSON.parse(raw) : {};
      await AsyncStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, language: code }));
    } catch (e) {
      console.warn('Could not save language:', e.message);
    }
  }, []);

  const t = useCallback(
    (key, vars) => translate(language, key, vars),
    [language]
  );

  const value = useMemo(
    () => ({ language, setLanguage, t, languages: LANGUAGES, languageLoaded, hasSelectedLanguage }),
    [language, setLanguage, t, languageLoaded, hasSelectedLanguage]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within an I18nProvider');
  return ctx;
}
