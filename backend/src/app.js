const express = require("express");
const cors = require("cors");

const { env, validateEnv } = require("./config/env");
const apiRoutes = require("./routes");
const { UPLOADS_DIR } = require("./middleware/upload");
const { notFound, errorHandler } = require("./middleware/errorHandler");
const { generalLimiter } = require("./middleware/rateLimiter");

// Fail fast if required env vars are missing — safe to call here even
// though this module can be imported multiple times (e.g. by a
// serverless function on a warm container): validateEnv() only reads
// process.env and logs/throws, it doesn't do anything stateful that
// would go wrong if it ran more than once per process.
validateEnv();

const app = express();

// ---------- Global middleware ----------
const corsOptions =
  env.corsOrigin === "*"
    ? { origin: true }
    : { origin: env.corsOrigin.split(",").map((o) => o.trim()) };
app.use(cors(corsOptions));

app.use(express.json({ limit: "1mb" }));
app.use(express.urlencoded({ extended: true }));

// Applies to every /api/v1 route; individual routers add stricter
// limits on top of this for auth, scanning, and comparisons.
app.use("/api/v1", generalLimiter);

// Serve uploaded images statically: GET /uploads/<filename>
// NOTE: on Vercel this serves from /tmp (see middleware/upload.js),
// which is ephemeral — fine for a request/response cycle, not a
// durable place to keep scan images long-term. See README.
app.use("/uploads", express.static(UPLOADS_DIR));

// ---------- Routes ----------
app.use("/api/v1", apiRoutes);

// ---------- Error handling ----------
app.use(notFound);
app.use(errorHandler);

module.exports = app;
