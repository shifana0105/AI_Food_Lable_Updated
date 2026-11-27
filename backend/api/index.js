// Vercel serverless entry point.
//
// Vercel's Node.js builder treats any exported Express app as a
// request handler automatically — no app.listen() needed or wanted
// here (Vercel's own edge/runtime layer handles the actual socket).
//
// MongoDB connection: connectDB() is called on every invocation, but
// it's a no-op once a connection is already live (see config/db.js) —
// necessary because a "warm" serverless container can handle many
// requests across its lifetime, and each one needs a guaranteed-live
// connection without paying the cost of reconnecting every time.
const app = require("../src/app");
const connectDB = require("../src/config/db");

connectDB().catch((err) => {
  console.warn("MongoDB connection error (serverless):", err.message);
});

module.exports = app;
