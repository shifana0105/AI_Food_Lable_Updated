const asyncHandler = require("../utils/asyncHandler");
const ApiError = require("../utils/ApiError");
const { sendSuccess } = require("../utils/apiResponse");
const { sendChatMessage } = require("../services/chatService");

const MAX_MESSAGE_LENGTH = 1000;
const MAX_HISTORY_TURNS = 20;

// Interface language codes NutriBot can answer in. Anything else falls
// back to English rather than failing the request.
const SUPPORTED_LANGUAGES = {
  en: "English",
  ta: "Tamil",
  hi: "Hindi",
  ml: "Malayalam",
  te: "Telugu",
  kn: "Kannada",
};

/**
 * POST /api/v1/chat/message
 * Body: { message: string, history?: [{role, text}], profile?: object, productContext?: object }
 *
 * The frontend sends the user's health profile and (when open) the
 * current scan result with each request, since this app keeps that
 * data client-side (AsyncStorage) rather than persisting a server-side
 * profile — so this endpoint has no way to look it up itself.
 */
const sendMessage = asyncHandler(async (req, res) => {
  const { message, history, profile, productContext, language } = req.body || {};

  if (!message || typeof message !== "string" || !message.trim()) {
    throw ApiError.badRequest("A message is required.");
  }
  if (message.length > MAX_MESSAGE_LENGTH) {
    throw ApiError.badRequest(`Message is too long (max ${MAX_MESSAGE_LENGTH} characters).`);
  }

  const safeHistory = Array.isArray(history)
    ? history
        .filter((t) => t && typeof t.text === "string" && (t.role === "user" || t.role === "assistant"))
        .slice(-MAX_HISTORY_TURNS)
    : [];

  const reply = await sendChatMessage({
    message: message.trim(),
    history: safeHistory,
    profile: profile && typeof profile === "object" ? profile : null,
    productContext: productContext && typeof productContext === "object" ? productContext : null,
    languageName: SUPPORTED_LANGUAGES[language] || "English",
  });

  return sendSuccess(res, {
    message: "NutriBot replied.",
    data: { reply },
  });
});

module.exports = { sendMessage };
