const express = require("express");
const { sendMessage } = require("../controllers/chatController");
const { protect } = require("../middleware/auth");
const { chatLimiter } = require("../middleware/rateLimiter");

const router = express.Router();

router.use(protect);

router.post("/message", chatLimiter, sendMessage);

module.exports = router;
