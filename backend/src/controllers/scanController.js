const path = require("path");
const fs = require("fs/promises");
const ScanHistory = require("../models/ScanHistory");
const ApiError = require("../utils/ApiError");
const asyncHandler = require("../utils/asyncHandler");
const { sendSuccess } = require("../utils/apiResponse");
const { extractTextFromImage, checkOcrHealth } = require("../services/ocrService");
const { UPLOADS_DIR } = require("../middleware/upload");

/**
 * POST /api/v1/scan/upload  (protected)
 * multipart/form-data with field name "image".
 *
 * Flow:
 *  1. Multer has already saved the image to src/uploads (req.file)
 *  2. Build the public imageURL (uploads are served statically)
 *  3. Forward the saved image to the OCR microservice via Axios
 *  4. Persist the scan in MongoDB
 *  5. Return the OCR result to the client
 */
const uploadAndScan = asyncHandler(async (req, res) => {
  if (!req.file) {
    throw ApiError.badRequest('An image file is required. Use form-data field name "image".');
  }

  // Build the image URL from the actual request the client used to reach
  // this server — not a static configured BASE_URL. This matters because
  // a phone on the same Wi-Fi reaches the backend via the computer's LAN
  // IP (e.g. http://192.168.1.23:5000), while a browser on the same
  // machine reaches it via localhost — a hardcoded BASE_URL can only be
  // right for one of those at a time. Deriving it from req.protocol/host
  // means it's automatically correct for whichever client just connected.
  const imageURL = `${req.protocol}://${req.get("host")}/uploads/${req.file.filename}`;

  // Forward the locally saved copy to the OCR microservice
  const ocrResult = await extractTextFromImage(req.file.path, req.file.originalname);

  let scanId = "scan_" + Date.now();
  let scannedAt = new Date();

  const { isDbConnected } = require("../config/db");

  if (isDbConnected()) {
    try {
      const scan = await ScanHistory.create({
        userId: req.user._id || req.user.id,
        imageURL,
        extractedText: ocrResult.cleanText,
        averageConfidence: ocrResult.averageConfidence,
        scannedAt,
      });
      scanId = scan._id;
      scannedAt = scan.scannedAt;
    } catch (e) {
      console.warn("Scan history save warning:", e.message);
    }
  }

  return sendSuccess(res, {
    statusCode: 201,
    message: "Image scanned successfully.",
    data: {
      scanId,
      imageURL,
      scannedAt,

      ocr: {
        raw_text: ocrResult.rawText,
        clean_text: ocrResult.cleanText,
        average_confidence: ocrResult.averageConfidence,
        lines: ocrResult.lines,
        processing_time: ocrResult.processingTime,
      },

      parsed_label: ocrResult.parsedLabel,
      ml_features: ocrResult.mlFeatures,
      analysis: ocrResult.analysis,
      prediction: ocrResult.prediction,
    },
  });
});

/**
 * GET /api/v1/scan/history  (protected)
 * Query params: page (default 1), limit (default 10, max 50)
 */
const getScanHistory = asyncHandler(async (req, res) => {
  const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 10, 1), 50);
  const skip = (page - 1) * limit;

  const [scans, total] = await Promise.all([
    ScanHistory.find({ userId: req.user._id }).sort({ scannedAt: -1 }).skip(skip).limit(limit),
    ScanHistory.countDocuments({ userId: req.user._id }),
  ]);

  return sendSuccess(res, {
    statusCode: 200,
    message: "Scan history fetched.",
    data: {
      scans,
      pagination: {
        page,
        limit,
        total,
        totalPages: Math.ceil(total / limit) || 1,
      },
    },
  });
});

/**
 * GET /api/v1/scan/:id  (protected)
 * Returns a single scan, only if it belongs to the authenticated user.
 */
const getScanById = asyncHandler(async (req, res) => {
  const scan = await ScanHistory.findOne({ _id: req.params.id, userId: req.user._id });

  if (!scan) {
    throw ApiError.notFound("Scan not found.");
  }

  return sendSuccess(res, {
    statusCode: 200,
    message: "Scan fetched.",
    data: { scan },
  });
});

/**
 * DELETE /api/v1/scan/:id  (protected)
 * Deletes a scan record, only if it belongs to the authenticated user.
 * Also removes its stored image file from disk — without this, deleted
 * scans would leave orphaned image files behind forever, growing disk
 * usage unboundedly with no way for the user to actually reclaim it.
 */
const deleteScan = asyncHandler(async (req, res) => {
  const scan = await ScanHistory.findOneAndDelete({ _id: req.params.id, userId: req.user._id });

  if (!scan) {
    throw ApiError.notFound("Scan not found.");
  }

  if (scan.imageURL) {
    const filename = path.basename(scan.imageURL);
    const filePath = path.join(UPLOADS_DIR, filename);
    try {
      await fs.unlink(filePath);
    } catch (err) {
      // Not fatal — the DB record is already gone, which is what the
      // user actually asked for. A missing/already-removed file (e.g.
      // on an ephemeral filesystem after a redeploy) shouldn't fail
      // the request.
      if (err.code !== "ENOENT") {
        console.warn(`Could not remove scan image ${filePath}:`, err.message);
      }
    }
  }

  return sendSuccess(res, {
    statusCode: 200,
    message: "Scan deleted.",
    data: { scanId: scan._id },
  });
});

/**
 * GET /api/v1/scan/ocr/health  (protected)
 * Proxies the OCR microservice health check.
 */
const ocrHealth = asyncHandler(async (_req, res) => {
  const health = await checkOcrHealth();

  return sendSuccess(res, {
    statusCode: 200,
    message: health.reachable ? "OCR service is reachable." : "OCR service is unreachable.",
    data: health,
  });
});

module.exports = { uploadAndScan, getScanHistory, getScanById, deleteScan, ocrHealth };
