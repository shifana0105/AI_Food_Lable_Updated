const dotenv = require("dotenv");

dotenv.config();

/**
 * Centralized, validated environment configuration.
 * Every other module reads env values from here — never from process.env directly.
 */
const env = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || "development",
  baseUrl: process.env.BASE_URL || `http://localhost:${process.env.PORT || 5000}`,
  mongodbUri: process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/food_label_reader",
  jwtSecret: process.env.JWT_SECRET || "nutriscan_secret_jwt_key_2026",
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || "7d",
  ocrServiceUrl: process.env.OCR_SERVICE_URL || "http://localhost:8000",
  ocrTimeoutMs: Number(process.env.OCR_TIMEOUT_MS) || 60000,
  corsOrigin: process.env.CORS_ORIGIN || "*",
  openFoodFactsBaseUrl: process.env.OFF_BASE_URL || "https://world.openfoodfacts.org",
  openFoodFactsSearchBaseUrl: process.env.OFF_SEARCH_BASE_URL || "https://world.openfoodfacts.org",
  openFoodFactsSearchApiUrl:
    process.env.OFF_SEARCH_API_URL || "https://search.openfoodfacts.org/search",
  openFoodFactsUserAgent:
    process.env.OFF_USER_AGENT || "NutriScan-AI-Food-Label-Reader/1.0 (student project)",
  openFoodFactsTimeoutMs: Number(process.env.OFF_TIMEOUT_MS) || 10000,
  // Left blank intentionally — the project owner adds this separately.
  // The chat feature returns a clear "not configured" error until it's set.
  geminiApiKey: process.env.GEMINI_API_KEY || "",
};

/**
 * Check environment configuration and log warnings if using defaults.
 * In production, a missing JWT_SECRET is a hard stop — booting with
 * the hardcoded fallback would mean anyone who has read this (public,
 * open-source-style) codebase could forge a valid login token for any
 * user. Development keeps the friendly fallback so the app still runs
 * out of the box for local testing/demos.
 */
function validateEnv() {
  if (!process.env.MONGODB_URI) {
    console.log("ℹ️ MONGODB_URI not in process.env, using default local URI.");
  }
  if (!process.env.JWT_SECRET) {
    if (env.nodeEnv === "production") {
      throw new Error(
        "JWT_SECRET must be set in production. Refusing to start with the " +
          "default development secret — see backend/.env.example."
      );
    }
    console.warn(
      "⚠️  JWT_SECRET not set — using a default development secret. " +
        "This is fine for local testing, but NEVER deploy to production without " +
        "setting a real, random JWT_SECRET in your .env file."
    );
  }
  if (env.corsOrigin === "*" && env.nodeEnv === "production") {
    console.warn(
      "⚠️  CORS_ORIGIN is '*' in production — this allows any website to call " +
        "this API. Set CORS_ORIGIN to your actual frontend domain(s) before deploying."
    );
  }
  if (env.geminiApiKey) {
    console.log("✅ GEMINI_API_KEY detected — NutriBot chat is enabled.");
  } else {
    console.warn(
      "⚠️  GEMINI_API_KEY not set — NutriBot chat will respond with a " +
        "'not configured' message until you add it to backend/.env. " +
        "Everything else in the app works without it."
    );
  }
}

module.exports = { env, validateEnv };

