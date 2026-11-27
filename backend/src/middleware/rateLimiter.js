const rateLimit = require("express-rate-limit");

/**
 * Rate limiters, tiered by how expensive/abusable each route is.
 *
 *  - authLimiter: protects login/register from brute-force credential
 *    guessing.
 *  - scanLimiter: protects the OCR pipeline (PaddleOCR is CPU-heavy;
 *    each request costs real compute time on the OCR microservice).
 *  - compareLimiter: protects the Open Food Facts integration — OFF is
 *    a free, shared public service, and their usage policy expects
 *    reasonable, non-abusive traffic from any one client.
 *  - generalLimiter: a generous fallback for everything else, mainly
 *    to blunt basic denial-of-service / scripted abuse.
 *
 * All limiters key on IP address (express-rate-limit's default) and
 * return a standard { success: false, message } body so the frontend's
 * existing error handling (which already reads response.data.message)
 * displays a normal error rather than a raw 429 with no context.
 */

function makeLimiter({ windowMs, max, message }) {
  return rateLimit({
    windowMs,
    max,
    standardHeaders: true,
    legacyHeaders: false,
    message: { success: false, message },
    handler: (_req, res, _next, options) => {
      res.status(options.statusCode).json(options.message);
    },
  });
}

const generalLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 300,
  message: "Too many requests. Please slow down and try again shortly.",
});

const authLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 20,
  message: "Too many login/register attempts. Please try again in a few minutes.",
});

const scanLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many label scans in a short time. Please wait a few minutes before scanning again.",
});

const compareLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many comparison requests in a short time. Please wait a few minutes and try again.",
});

const chatLimiter = makeLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "You've sent a lot of messages to NutriBot in a short time. Please wait a few minutes.",
});

module.exports = { generalLimiter, authLimiter, scanLimiter, compareLimiter, chatLimiter };
