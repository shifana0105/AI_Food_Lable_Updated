const express = require("express");
const { findAlternatives } = require("../controllers/compareController");
const { protect } = require("../middleware/auth");
const { compareLimiter } = require("../middleware/rateLimiter");

const router = express.Router();

router.use(protect);

router.post("/alternatives", compareLimiter, findAlternatives);

module.exports = router;
