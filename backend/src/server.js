const { env } = require("./config/env");
const connectDB = require("./config/db");
const app = require("./app");

// ---------- Boot (local / traditional hosting only) ----------
// Vercel's serverless entry point (backend/api/index.js) does NOT use
// this file — it imports app.js directly and never calls listen(),
// since Vercel's own runtime handles the actual request routing.
async function start() {
  const server = app.listen(env.port, () => {
    console.log(`Backend running in ${env.nodeEnv} mode on port ${env.port}`);
    console.log(`OCR service target: ${env.ocrServiceUrl}`);
  });

  connectDB().catch((err) => {
    console.warn("MongoDB connection background error:", err.message);
  });

  // Graceful shutdown
  const shutdown = (signal) => {
    console.log(`${signal} received. Shutting down gracefully...`);
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

start();

module.exports = app;
