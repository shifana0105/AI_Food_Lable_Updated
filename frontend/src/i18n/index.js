import { createContext, useContext, useEffect, useState, useCallback, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import en from './translations/en';
import ta from './translations/ta';
import hi from './translations/hi';
import ml from './translations/ml';
import te from './translations/te';
import kn from './translations/kn';

// The six supported interface languages. `englishName` is the readable
// name used in English text and for backend/AI prompts; `nativeLabel` is
// what the language picker shows, so a user can always find their own
// language even when the app is currently in another one.
export const LANGUAGES = [
  { code: 'en', englishName: 'English', nativeLabel: 'English' },
  { code: 'ta', englishName: 'Tamil', nativeLabel: 'தமிழ்' },
  { code: 'hi', englishName: 'Hindi', nativeLabel: 'हिन्दी' },
  { code: 'ml', englishName: 'Malayalam', nativeLabel: 'മലയാളം' },
  { code: 'te', englishName: 'Telugu', nativeLabel: 'తెలుగు' },
  { code: 'kn', englishName: 'Kannada', nativeLabel: 'ಕನ್ನಡ' },
];

const TRANSLATIONS = { en, ta, hi, ml, te, kn };

const LANGUAGE_KEY = 'nutriscan_language';
const PREFS_KEY = 'nutriscan_prefs';

export function languageEnglishName(code) {
  return LANGUAGES.find((l) => l.code === code)?.englishName || 'English';
}

const I18nContext = createContext(null);

export function I18nProvider({ children }) {
  // English is the default for new users; a saved choice is loaded on
  // launch (before that, English renders, then switches once loaded).
  const [language, setLanguageState] = useState('en');

  useEffect(() => {
    let mounted = true;
    AsyncStorage.getItem(LANGUAGE_KEY)
      .then((saved) => {
        if (mounted && saved && TRANSLATIONS[saved]) setLanguageState(saved);
      })
      .catch(() => {});
    return () => { mounted = false; };
  }, []);

  const setLanguage = useCallback(async (code) => {
    if (!TRANSLATIONS[code]) return;
    setLanguageState(code);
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
    (key, vars) => {
      const table = TRANSLATIONS[language] || en;
      let text = table[key] ?? en[key] ?? key;
      if (vars) {
        Object.keys(vars).forEach((name) => {
          text = text.split(`{${name}}`).join(String(vars[name]));
        });
      }
      return text;
    },
    [language]
  );

  const value = useMemo(
    () => ({ language, setLanguage, t, languages: LANGUAGES }),
    [language, setLanguage, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n() {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error('useI18n must be used within an I18nProvider');
  return ctx;
}
