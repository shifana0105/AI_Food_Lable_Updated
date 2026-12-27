import { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { setOnboardingComplete } from "../services/api";
import {
  loginRequest,
  registerRequest,
  setSession,
  clearSession,
  getToken,
  getStoredUser,
  setRememberedEmail,
  registerUnauthorizedHandler,
} from '../services/api';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [isLoading, setIsLoading] = useState(true); // restoring session on launch
  const [sessionExpiredMessage, setSessionExpiredMessage] = useState('');

  // If any API call comes back 401 (token invalid or expired — e.g.
  // because the backend's JWT_SECRET changed since this session's
  // token was issued), drop back to a clean logged-out state instead
  // of leaving the app stuck showing "Invalid token." on whatever
  // screen happened to make the failing request.
  useEffect(() => {
    registerUnauthorizedHandler(() => {
      setUser(null);
      setSessionExpiredMessage('Your session expired. Please log in again.');
    });
  }, []);

  // Restore session from AsyncStorage on app launch (SplashScreen shows meanwhile)
  useEffect(() => {
    let mounted = true;

    async function restoreSession() {
      try {
        const token = await getToken();
        if (token) {
          const storedUser = await getStoredUser();
          if (mounted && storedUser) setUser(storedUser);
        }
      } catch (e) {
        console.log('[v0] Failed to restore session:', e.message);
      } finally {
        // Keep splash visible briefly so it doesn't flash
        setTimeout(() => {
          if (mounted) setIsLoading(false);
        }, 1200);
      }
    }

    restoreSession();
    return () => {
      mounted = false;
    };
  }, []);

  const login = useCallback(async (email, password) => {
    const data = await loginRequest(email, password);
    await setSession(data.token, data.user);
    await setOnboardingComplete(true);
    // Remember only the email, so the login form pre-fills next time.
    await setRememberedEmail(data.user?.email || email);
    setUser(data.user);
    setSessionExpiredMessage('');
    return data.user;
  }, []);

  const register = useCallback(async (name, email, password) => {
    const data = await registerRequest(name, email, password);
    await setSession(data.token, data.user);
    await setRememberedEmail(data.user?.email || email);
    // Every new registered user should complete onboarding
    await setOnboardingComplete(false);
    setUser(data.user);
    setSessionExpiredMessage('');
    return data.user;
  }, []);

  const logout = useCallback(async () => {
    await clearSession();
    setUser(null);
    setSessionExpiredMessage('');
  }, []);


  return (
    <AuthContext.Provider value={{ user, isLoading, login, register, logout, sessionExpiredMessage }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within an AuthProvider');
  return ctx;
}
