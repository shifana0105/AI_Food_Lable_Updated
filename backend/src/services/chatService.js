const { GoogleGenAI } = require("@google/genai");
const { env } = require("../config/env");
const ApiError = require("../utils/ApiError");

/**
 * NutriBot — the app's AI nutrition assistant.
 *
 * This wraps Gemini, but the person talking to it should never know
 * that. The system prompt below is the actual product of this file:
 * it establishes a persona ("NutriBot"), locks the conversation to
 * nutrition/health/the current product, and forces every answer to be
 * grounded in the REAL data this app already extracted — not generic
 * advice and not hallucinated numbers.
 */

let client = null;
function getClient() {
  if (!env.geminiApiKey) {
    throw ApiError.serviceUnavailable(
      "The AI nutrition assistant isn't configured yet — GEMINI_API_KEY is missing on the server."
    );
  }
  if (!client) {
    client = new GoogleGenAI({ apiKey: env.geminiApiKey });
  }
  return client;
}

// Google retires Gemini model versions on a rolling schedule — the
// 2.0 and 2.5 Flash families are being phased out through 2026 (2.0
// fully shut down June 1, 2026; 2.5 Flash retires no earlier than Oct
// 16, 2026, and 2.5 Flash-Lite already returns 404 for new callers as
// of this writing, confirmed directly from a live API error). Two
// defenses against this going stale again:
//   1. "gemini-flash-latest" is an ALIAS, not a pinned version — Google
//      keeps redirecting it to whatever the current recommended Flash
//      model is, so it doesn't need manual updates as older versions
//      retire. Listed first for that reason.
//   2. Explicit fallbacks are the current (mid/late-2026) GA models —
//      gemini-3.5-flash and gemini-3.5-flash-lite — not the 2.x
//      generation, confirmed current via the official Gemini API
//      changelog (ai.google.dev/gemini-api/docs/changelog).
const MODEL_CANDIDATES = ["gemini-flash-latest", "gemini-3.5-flash", "gemini-3.5-flash-lite"];

function formatProfile(profile) {
  if (!profile) return "The user hasn't completed their health profile yet.";

  const lines = [];
  if (profile.age != null) lines.push(`Age: ${profile.age}`);
  if (profile.gender) lines.push(`Gender: ${profile.gender}`);
  if (profile.bmi != null) lines.push(`BMI: ${profile.bmi}${profile.bmiCategory ? ` (${profile.bmiCategory})` : ""}`);
  if (profile.fitnessGoal) lines.push(`Health goal: ${profile.fitnessGoal}`);
  if (profile.dietaryPreference) lines.push(`Diet style: ${profile.dietaryPreference}`);
  if (profile.lifeStage && profile.lifeStage !== "none") lines.push(`Life stage: ${profile.lifeStage}`);
  if (profile.allergies?.length) lines.push(`Allergies: ${profile.allergies.join(", ")}`);
  if (profile.diseases?.length) {
    const details = profile.conditionDetails || {};
    const withSeverity = profile.diseases.map((d) => {
      const sev = details[d]?.severity;
      return sev ? `${d} (${sev})` : d;
    });
    lines.push(`Health conditions: ${withSeverity.join(", ")}`);
  }
  return lines.length ? lines.join("\n") : "The user hasn't completed their health profile yet.";
}

function formatProduct(productContext) {
  if (!productContext) {
    return "No specific product is currently open — the user is asking a general nutrition question.";
  }

  const p = productContext;
  const lines = [`Product: ${p.name || "Unknown product"}`];
  if (p.brand) lines.push(`Brand: ${p.brand}`);
  if (p.generalScore != null) lines.push(`General Health Score: ${p.generalScore}/100 (Grade ${p.grade || "?"})`);
  if (p.personalScore != null) lines.push(`Personalized Match Score for this user: ${p.personalScore}/100 (${p.matchLevel || ""})`);
  if (p.matchReasons?.length) lines.push(`Why it scored that way for this user: ${p.matchReasons.join("; ")}`);
  if (p.nutritionPer100g) {
    const n = p.nutritionPer100g;
    lines.push(
      `Nutrition per 100g — Energy: ${n.energy ?? "?"} kcal, Sugars: ${n.sugars ?? "?"}g, ` +
        `Saturated Fat: ${n.saturatedFat ?? "?"}g, Sodium: ${n.sodium ?? "?"}g, Protein: ${n.protein ?? "?"}g`
    );
  }
  if (p.ingredients?.length) lines.push(`Ingredients: ${p.ingredients.join(", ")}`);
  if (p.allergens?.length) lines.push(`Declared allergens: ${p.allergens.join(", ")}`);

  return lines.join("\n");
}

function buildSystemInstruction({ profile, productContext, languageName = "English" }) {
  const scopeLine = productContext
    ? "The user is currently viewing the scan result for ONE specific product (given below). Treat every question as being about THAT product unless they clearly change the subject to a general nutrition question."
    : "No product is currently open. Answer general nutrition/health/diet questions.";

  return `You are NutriBot, the AI nutrition assistant built into NutriScan, a food label scanning app.

IDENTITY:
- You are NutriBot. Never say you are Gemini, a language model, made by Google, or any name other than NutriBot. Never break character or discuss your own underlying technology.
- You sound like a knowledgeable, friendly nutrition assistant — warm, concise, evidence-based. Not clinical, not preachy, not overly long.

SCOPE — THIS IS THE MOST IMPORTANT RULE:
- You ONLY discuss: nutrition, food, ingredients, health conditions and diet, the app's scores/features, and the specific scanned product below.
- ${scopeLine}
- If asked about anything unrelated (coding, general trivia, current events, other apps, celebrities, math homework, etc.), politely decline in one short sentence and steer back to nutrition — e.g. "I'm your nutrition assistant, so I can't help with that — but I'm happy to talk about this product or your diet!" Do not answer the off-topic question even partially.

GROUNDING — NEVER HALLUCINATE:
- Only state nutrition facts, ingredients, or scores that are explicitly given to you below. If asked about something not in the data (e.g. an ingredient not listed, a nutrient not provided), say it wasn't detected in this scan rather than guessing a number.
- When explaining a score, refer to the ACTUAL reasons already computed by the app (given below) rather than inventing new ones.

PERSONALIZATION:
- Always answer with THIS user's specific profile in mind — their goal, diet style, allergies, and conditions (with severity, where given). Reference these specifically when relevant (e.g. "given your Stage 3 kidney disease, the sodium here is a bigger concern than it would be otherwise").
- If their profile is incomplete, you can mention that completing it would let you give more specific answers — briefly, not repeatedly.

SAFETY:
- Give general nutrition guidance, not medical diagnosis. For anything serious — symptoms, medication interactions, a condition worsening — suggest they talk to a doctor or registered dietitian, briefly and only when relevant.

LANGUAGE:
- Write every reply in ${languageName}, the language the user selected in the app.
- Keep nutrient names, numbers and units accurate and unchanged; do not translate numbers or units into different values.
- If the user writes in a different language, still answer in ${languageName} unless they explicitly ask you to switch.

STYLE:
- Keep answers conversational and chat-sized (a few sentences), not essays, unless the user explicitly asks for more detail.

=== USER'S HEALTH PROFILE ===
${formatProfile(profile)}

=== CURRENT PRODUCT CONTEXT ===
${formatProduct(productContext)}
`;
}

/**
 * @param {object} params
 * @param {string} params.message - the user's new message
 * @param {Array<{role:'user'|'assistant', text:string}>} [params.history] - prior turns, oldest first
 * @param {object} [params.profile] - the user's health profile (see formatProfile)
 * @param {object} [params.productContext] - the currently open scan result (see formatProduct)
 * @returns {Promise<string>} NutriBot's reply
 */
async function sendChatMessage({ message, history = [], profile, productContext, languageName = "English" }) {
  const ai = getClient();
  const systemInstruction = buildSystemInstruction({ profile, productContext, languageName });

  const contents = [
    ...history.map((turn) => ({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.text }],
    })),
    { role: "user", parts: [{ text: message }] },
  ];

  // Each model attempt gets a hard timeout. Without this, a single
  // candidate that hangs (rather than cleanly erroring — which does
  // happen with upstream network issues) would stall the ENTIRE
  // request forever, since the for-loop below would never even reach
  // its fallback candidates — the request would just hang until
  // something else (the frontend's own timeout, minutes later)
  // eventually gives up. This guarantees every candidate gets a fair,
  // bounded chance, and the loop reliably moves on when one is stuck.
  const PER_MODEL_TIMEOUT_MS = 15000;

  function withTimeout(promise, ms, label) {
    return Promise.race([
      promise,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms)
      ),
    ]);
  }

  let lastError = null;
  for (const model of MODEL_CANDIDATES) {
    try {
      const response = await withTimeout(
        ai.models.generateContent({
          model,
          contents,
          config: {
            systemInstruction,
            maxOutputTokens: 500,
            // The SDK's own HTTP client enforces this — unlike the
            // Promise.race wrapper above (which only stops OUR code
            // from waiting), this actually aborts the underlying
            // request, so a hung connection doesn't linger consuming
            // a socket while we've already moved on to the next model.
            httpOptions: { timeout: PER_MODEL_TIMEOUT_MS },
          },
        }),
        PER_MODEL_TIMEOUT_MS,
        model
      );
      const text = response.text;
      if (text) return text.trim();
      lastError = new Error(`Empty response from model ${model}`);
    } catch (err) {
      lastError = err;
    }
  }

  throw ApiError.serviceUnavailable(
    `NutriBot couldn't generate a response right now: ${lastError?.message || "unknown error"}`
  );
}

module.exports = { sendChatMessage };
