const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const multer = require("multer");
const ApiError = require("../utils/ApiError");

// Vercel's serverless filesystem is read-only except for /tmp, and
// /tmp itself is ephemeral (not guaranteed to persist between
// invocations or survive a redeploy) — Vercel sets process.env.VERCEL
// automatically, so this detects that environment without needing a
// manual flag. Locally (and on any traditional host with a real
// persistent disk), this keeps writing to backend/src/uploads exactly
// as before. For a real production deployment on Vercel, scan images
// need real object storage (S3, Cloudinary, etc.) instead of local
// disk entirely — see README's deployment section.
const UPLOADS_DIR = process.env.VERCEL
  ? path.join("/tmp", "uploads")
  : path.join(__dirname, "..", "uploads");

// Ensure the uploads directory exists at boot
if (!fs.existsSync(UPLOADS_DIR)) {
  fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

const ALLOWED_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "image/bmp" , "image/avif"];
const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase() || ".jpg";
    const unique = `${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
    cb(null, `scan-${unique}${ext}`);
  },
});

const fileFilter = (_req, file, cb) => {
  if (ALLOWED_MIME_TYPES.includes(file.mimetype)) {
    cb(null, true);
  } else {
    cb(
      ApiError.badRequest(
        `Unsupported file type "${file.mimetype}". Allowed: ${ALLOWED_MIME_TYPES.join(", ")}`
      )
    );
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_FILE_SIZE_BYTES },
});

module.exports = { upload, UPLOADS_DIR };
