import axios from "axios";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { Platform } from "react-native";
import Constants from "expo-constants";
import { hashPassword, randomSalt } from "../utils/sha256";

// ---------------------------------------------------------------------------
// API Configuration
// ---------------------------------------------------------------------------
// The backend runs on http://localhost:5000 (API routes under /api/v1).
//
// "localhost" only means "this same machine" — that's correct when the
// frontend runs in a desktop browser (web), but it is WRONG when running
// through Expo Go on a physical phone: there, "localhost" refers to the
// phone itself, not your computer, so every API call would silently fail
// to connect (this is the #1 cause of "login/scan doesn't work on my
// phone but works on my laptop").
//
// Fix: when running via Expo Go / a dev client, Expo already knows your
// computer's LAN IP (it's how your phone found the Metro bundler to load
// the app in the first place) — it's exposed as
// Constants.expoConfig.hostUri, e.g. "192.168.1.23:8081". We reuse that
// same IP for the backend, so no manual configuration is needed: as long
// as your phone and computer are on the same Wi-Fi network, this just
// works automatically.
//
// You can still override this explicitly (e.g. for a real deployed
// backend) by setting EXPO_PUBLIC_API_BASE_URL before starting Expo:
//   EXPO_PUBLIC_API_BASE_URL=https://your-api.example.com/api/v1 npm run dev
// ---------------------------------------------------------------------------

function resolveApiBaseUrl() {
  if (process.env.EXPO_PUBLIC_API_BASE_URL) {
    return process.env.EXPO_PUBLIC_API_BASE_URL;
  }

  if (Platform.OS === "web") {
    return "http://localhost:5000/api/v1";
  }

  // Native (Expo Go / dev client): pull the LAN IP Expo used to serve
  // this app to the device, and point the backend at that same host.
  const hostUri = Constants.expoConfig?.hostUri || Constants.manifest2?.extra?.expoGo?.debuggerHost;
  const host = hostUri ? hostUri.split(":")[0] : null;

  if (host) {
    return `http://${host}:5000/api/v1`;
  }

  // Last-resort fallback (e.g. a standalone build with no dev host info).
  // This will only work on an emulator/simulator, not a physical device.
  console.warn(
    "Could not detect the dev machine's LAN IP from Expo — falling back to " +
      "localhost, which will NOT work on a physical phone. Set " +
      "EXPO_PUBLIC_API_BASE_URL explicitly if this happens."
  );
  return "http://localhost:5000/api/v1";
}

export const API_BASE_URL = resolveApiBaseUrl();

// Keep API_URL available in case other files import it.
export const API_URL = API_BASE_URL;

const api = axios.create({
  baseURL: API_BASE_URL,
  timeout: 60000, // 60 seconds
});

// ---------------------------------------------------------------------------
// Session-expiry handling
// ---------------------------------------------------------------------------
// If the backend's JWT_SECRET changes (e.g. it was only just set after
// the app was already logged in once — the token was signed under a
// different secret than the one now verifying it), or a token genuinely
// expires, every protected request starts returning 401 "Invalid token."
// Without this, the app stayed in a broken half-logged-in state: the
// user still saw themselves as logged in, but every action silently
// failed with a stray "Invalid token." string on whichever screen
// happened to make the request.
//
// This interceptor catches any 401 from any endpoint, clears the stale
// session, and notifies whoever has registered interest (AuthContext)
// so the app can cleanly drop back to the Login screen with a clear
// explanation, instead of a dead end.
let onUnauthorized = null;
export function registerUnauthorizedHandler(handler) {
  onUnauthorized = handler;
}

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    if (error.response?.status === 401) {
      await clearSession();
      onUnauthorized?.();
    }
    return Promise.reject(error);
  }
);

// ---------------------------------------------------------------------------
// Storage Keys
// ---------------------------------------------------------------------------

const TOKEN_KEY = "nutriscan_token";
const USER_KEY = "nutriscan_user";
const PROFILE_KEY = "nutriscan_profile";
const PREFS_KEY = "nutriscan_prefs";
const CHECKINS_KEY = "nutriscan_checkins";
const LAST_EMAIL_KEY = "nutriscan_last_email";

// ---------------------------------------------------------------------------
// Helper for simulated delay
// ---------------------------------------------------------------------------

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Token helpers
// ---------------------------------------------------------------------------

export async function getToken() {
  return AsyncStorage.getItem(TOKEN_KEY);
}

export async function setSession(token, user) {
  await AsyncStorage.setItem(TOKEN_KEY, token);
  await AsyncStorage.setItem(USER_KEY, JSON.stringify(user));
}

export async function getStoredUser() {
  const raw = await AsyncStorage.getItem(USER_KEY);
  return raw ? JSON.parse(raw) : null;
}

export async function clearSession() {
  await AsyncStorage.multiRemove([TOKEN_KEY, USER_KEY]);
}

// ---------------------------------------------------------------------------
// Remembered email
// ---------------------------------------------------------------------------
// Only the email address is remembered — never the password. The login
// form pre-fills it, and the user can still edit the field.

export async function getRememberedEmail() {
  try {
    return (await AsyncStorage.getItem(LAST_EMAIL_KEY)) || "";
  } catch (e) {
    return "";
  }
}

export async function setRememberedEmail(email) {
  const cleanEmail = (email || "").toLowerCase().trim();
  if (!cleanEmail) return;
  try {
    await AsyncStorage.setItem(LAST_EMAIL_KEY, cleanEmail);
  } catch (e) {
    console.warn("Could not remember email:", e.message);
  }
}

// ---------------------------------------------------------------------------
// Auth API (with seamless offline/local fallback)
// ---------------------------------------------------------------------------

const LOCAL_USERS_KEY = "nutriscan_local_users";

async function getLocalUsers() {
  try {
    const raw = await AsyncStorage.getItem(LOCAL_USERS_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch (e) {
    return [];
  }
}

async function saveLocalUsers(users) {
  try {
    await AsyncStorage.setItem(LOCAL_USERS_KEY, JSON.stringify(users));
  } catch (e) {
    console.warn("Failed to save local users:", e);
  }
}

export async function loginRequest(email, password) {
  const cleanEmail = (email || "").toLowerCase().trim();
  try {
    const response = await api.post("/auth/login", {
      email: cleanEmail,
      password,
    });

    return response.data.data;
  } catch (error) {
    console.log("LOGIN ERROR:", error.response?.data || error.message);

    // Explicit error from backend (e.g. invalid credentials)
    if (error.response?.data?.message) {
      throw new Error(error.response.data.message);
    }

    // Network / server unavailable fallback
    const users = await getLocalUsers();
    const existing = users.find((u) => u.email === cleanEmail);

    if (!existing) {
      throw new Error("Invalid email or password.");
    }

    let valid = false;

    if (existing.salt && existing.passwordHash) {
      valid = hashPassword(password, existing.salt) === existing.passwordHash;
    } else if (typeof existing.password === "string") {
      // Older build stored the password as plain text. Verify it once,
      // then replace it with a salted hash so it is never kept in the
      // clear again.
      valid = existing.password === password;
      if (valid) {
        existing.salt = randomSalt();
        existing.passwordHash = hashPassword(password, existing.salt);
        delete existing.password;
        await saveLocalUsers(users);
      }
    }

    if (!valid) {
      throw new Error("Invalid email or password.");
    }

    const user = { id: existing.id, name: existing.name, email: existing.email, createdAt: existing.createdAt };
    const token = "local_token_" + existing.id;
    return { token, user };
  }
}

export async function registerRequest(name, email, password) {
  const cleanName = (name || "").trim();
  const cleanEmail = (email || "").toLowerCase().trim();
  try {
    const response = await api.post("/auth/register", {
      name: cleanName,
      email: cleanEmail,
      password,
    });

    return response.data.data;
  } catch (error) {
    console.log("REGISTER ERROR:", error.response?.data || error.message);

    if (error.response?.data?.message) {
      throw new Error(error.response.data.message);
    }

    // Network / server unavailable fallback
    const users = await getLocalUsers();
    const existing = users.find((u) => u.email === cleanEmail);
    if (existing) {
      throw new Error("An account with this email already exists.");
    }

    const id = "local_" + Date.now();
    const createdAt = new Date().toISOString();
    const salt = randomSalt();
    // Salted hash only — the plain password is never written.
    const newUser = { id, name: cleanName, email: cleanEmail, salt, passwordHash: hashPassword(password, salt), createdAt };
    users.push(newUser);
    await saveLocalUsers(users);

    const user = { id, name: cleanName, email: cleanEmail, createdAt };
    const token = "local_token_" + id;
    return { token, user };
  }
}


export async function updatePassword(currentPassword, newPassword) {
  await delay(800);

  if (!currentPassword || !newPassword) {
    throw new Error("Current and new password are required");
  }

  if (newPassword.length < 6) {
    throw new Error("New password must be at least 6 characters");
  }

  return { success: true };
}

export async function updateEmail(newEmail) {
  await delay(800);

  if (!newEmail || !newEmail.includes("@")) {
    throw new Error("Valid email is required");
  }

  const user = await getStoredUser();

  if (user) {
    user.email = newEmail;
    await AsyncStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  return {
    success: true,
    email: newEmail,
  };
}

// ---------------------------------------------------------------------------
// Scan / OCR API
// ---------------------------------------------------------------------------

export async function uploadFoodLabel(imageAsset) {
  try {
    const token = await getToken();

    const formData = new FormData();

    if (Platform.OS === "web") {
      // Expo Web provides a real File object.
      if (!imageAsset?.file) {
        throw new Error("Image file is missing");
      }

      formData.append("image", imageAsset.file);
    } else {
      // Android / iOS
      formData.append("image", {
        uri: imageAsset.uri,
        name: imageAsset.fileName || "food.jpg",
        type: imageAsset.mimeType || "image/jpeg",
      });
    }

    console.log("UPLOAD URL:", `${API_BASE_URL}/scan/upload`);
    console.log("PLATFORM:", Platform.OS);
    console.log("IMAGE:", imageAsset);

    const response = await api.post("/scan/upload", formData, {
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "multipart/form-data",
      },
    });

    console.log("UPLOAD SUCCESS:", response.data);

    return response.data.data;
  } catch (error) {
    console.log("UPLOAD ERROR:", error.response?.data);
    console.log("STATUS:", error.response?.status);
    console.log("MESSAGE:", error.message);
    console.log("REQUEST URL:", error.config?.url);
    console.log("BASE URL:", error.config?.baseURL);

    throw new Error(
      error.response?.data?.message ||
        error.message ||
        "Upload failed"
    );
  }
}

/**
 * Fetches the user's real scan history (used for the "X scans" stat on
 * Home and the scan-history list) — not a fabricated count.
 * @param {number} [page]
 * @param {number} [limit]
 * @returns {Promise<{scans: Array, pagination: {total: number, page: number, limit: number}}>}
 */
export async function getScanHistory(page = 1, limit = 10) {
  try {
    const token = await getToken();
    const response = await api.get("/scan/history", {
      params: { page, limit },
      headers: { Authorization: `Bearer ${token}` },
    });
    return response.data.data;
  } catch (error) {
    throw new Error(
      error.response?.data?.message || error.message || "Could not load scan history."
    );
  }
}

// ---------------------------------------------------------------------------
// Product Comparison API (real products via Open Food Facts, proxied
// through the Node backend — see backend/src/services/openFoodFactsService.js)
// ---------------------------------------------------------------------------

/**
 * Finds real, branded alternative products in the same category as
 * the scanned product that are at least as healthy (by Nutri-Score
 * grade). Pass ingredients so the backend can still resolve a
 * category by searching ingredient keywords when the product name
 * itself wasn't readable (OCR often can't get a clean front-of-pack
 * name — it becomes "Unidentified Product" more often than the
 * ingredients list fails entirely).
 * @param {string} productName
 * @param {string} grade - the scanned product's own grade, 'A'-'E'
 * @param {string[]} [ingredients]
 * @returns {Promise<{category: string|null, alternatives: Array}>}
 */
export async function findAlternatives(productName, grade, ingredients = []) {
  try {
    const token = await getToken();

    const response = await api.post(
      "/compare/alternatives",
      { productName, grade, ingredients },
      { headers: { Authorization: `Bearer ${token}` } }
    );

    return response.data.data;
  } catch (error) {
    throw new Error(
      error.response?.data?.message || error.message || "Could not find alternative products."
    );
  }
}

// ---------------------------------------------------------------------------
// NutriBot Chat API
// ---------------------------------------------------------------------------

/**
 * Sends a message to NutriBot, the app's AI nutrition assistant.
 * The user's saved health profile is always included automatically so
 * every reply is personalized. Pass productContext to scope the
 * conversation to a specific scanned product.
 *
 * @param {string} message
 * @param {Array<{role:'user'|'assistant', text:string}>} history - prior turns, oldest first
 * @param {object|null} productContext - see ResultScreen's buildProductContext()
 * @returns {Promise<string>} NutriBot's reply text
 */
export async function sendChatMessage(message, history = [], productContext = null, language = "en") {
  try {
    const token = await getToken();
    const profile = await getProfile().catch(() => null);

    const response = await api.post(
      "/chat/message",
      { message, history, profile, productContext, language },
      {
        headers: { Authorization: `Bearer ${token}` },
        // The backend tries up to 3 model candidates with a 15s cap
        // each (see chatService.js) — bounding this just above that
        // worst case means a real, in-progress fallback sequence is
        // never cut off early, while still failing well before the
        // generic 60s upload timeout would leave the user wondering
        // if the chat is actually broken.
        timeout: 50000,
      }
    );

    return response.data.data.reply;
  } catch (error) {
    throw new Error(
      error.response?.data?.message || error.message || "NutriBot couldn't respond right now."
    );
  }
}

// ---------------------------------------------------------------------------
// Health Profile API
// ---------------------------------------------------------------------------

export async function getProfile() {
  await delay(500);

  const data = await AsyncStorage.getItem(PROFILE_KEY);

  if (data) {
    return JSON.parse(data);
  }

  return {
    age: 25,
    gender: "Other",
    height: 170,
    weight: 70,
    bmi: 24.2,
    bmiCategory: "normal",
    bmiSeverity: null,
    fitnessGoal: "Balanced Diet",
    allergies: ["Tree Nuts"],
    dietaryPreference: "Plant-Based",
    diseases: ["Diabetes"],
    conditionDetails: {
      Diabetes: { type: "Type 2", hba1c: null, fastingGlucose: null, severity: "moderate" },
    },
    lifeStage: "none",
  };
}

export async function setOnboardingComplete(value) {
  await AsyncStorage.setItem(
    "@nutriscan_onboarding_complete",
    JSON.stringify(value)
  );
}

export async function getOnboardingComplete() {
  const data = await AsyncStorage.getItem(
    "@nutriscan_onboarding_complete"
  );

  return data ? JSON.parse(data) : false;
}

export async function saveProfile(profile) {
  await delay(600);

  await AsyncStorage.setItem(
    PROFILE_KEY,
    JSON.stringify(profile)
  );

  return {
    success: true,
    profile,
  };
}

// ---------------------------------------------------------------------------
// Food Preferences API
// ---------------------------------------------------------------------------

export async function getPreferences() {
  await delay(400);

  const data = await AsyncStorage.getItem(PREFS_KEY);

  if (data) {
    return JSON.parse(data);
  }

  return {
    favouriteFoods: ["Apples", "Chicken Breast", "Broccoli"],
    dislikedFoods: ["Mushrooms", "Olives"],
    recentlyScanned: [],
  };
}

export async function savePreferences(preferences) {
  await delay(500);

  await AsyncStorage.setItem(
    PREFS_KEY,
    JSON.stringify(preferences)
  );

  return {
    success: true,
    preferences,
  };
}

// ---------------------------------------------------------------------------
// Diet Plan & Check-ins API
// ---------------------------------------------------------------------------

export async function getDietPlan() {
  await delay(700);

  // Mock diet plan data
  return {
    date: new Date().toISOString(),
    calorieTarget: 2200,
    meals: [
      {
        id: "1",
        type: "Breakfast",
        name: "Oatmeal & Berries",
        calories: 350,
        items: ["Oats", "Blueberries", "Almond Milk"],
      },
      {
        id: "2",
        type: "Lunch",
        name: "Grilled Chicken Salad",
        calories: 450,
        items: ["Chicken Breast", "Mixed Greens", "Olive Oil"],
      },
      {
        id: "3",
        type: "Dinner",
        name: "Salmon & Asparagus",
        calories: 550,
        items: ["Salmon fillet", "Asparagus", "Quinoa"],
      },
      {
        id: "4",
        type: "Snack",
        name: "Greek Yogurt",
        calories: 150,
        items: ["Yogurt", "Honey"],
      },
    ],
  };
}

export async function getCheckins() {
  await delay(400);

  const data = await AsyncStorage.getItem(CHECKINS_KEY);

  if (data) {
    return JSON.parse(data);
  }

  return {
    points: 150,
    streak: 3,
    todayChecked: false,
    history: [
      {
        date: new Date(Date.now() - 86400000).toISOString(),
        points: 10,
      },
    ],
  };
}

export async function postCheckin() {
  await delay(600);

  const data = await getCheckins();

  if (data.todayChecked) {
    return data;
  }

  const newData = {
    ...data,
    points: data.points + 10,
    streak: data.streak + 1,
    todayChecked: true,
    history: [
      ...data.history,
      {
        date: new Date().toISOString(),
        points: 10,
      },
    ],
  };

  await AsyncStorage.setItem(
    CHECKINS_KEY,
    JSON.stringify(newData)
  );

  return newData;
}