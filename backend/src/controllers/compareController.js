const asyncHandler = require("../utils/asyncHandler");
const ApiError = require("../utils/ApiError");
const { sendSuccess } = require("../utils/apiResponse");
const { resolveCategory, findBetterAlternatives } = require("../services/openFoodFactsService");

/**
 * POST /api/v1/compare/alternatives
 * Body: { productName: string, grade: 'A'-'E', ingredients?: string[] }
 *
 * Finds real, branded products (via Open Food Facts) in the same
 * category as the scanned product that are at least as healthy by
 * Nutri-Score. Returns an empty list — not an error — when nothing
 * usable could be resolved into a category, or when no qualifying
 * alternatives exist; the client decides how to present that.
 *
 * When productName is missing or unusable (OCR frequently can't read
 * a clean front-of-pack name — it ends up as "Unidentified Product"
 * far more often than the ingredients list fails entirely), category
 * resolution falls back to searching by ingredients instead of giving
 * up outright. Pass the scanned ingredients list to enable this.
 *
 * Tries the most SPECIFIC matching category first (better, more
 * relevant matches), and falls back to a broader category if the
 * specific one turns up too few results — a narrow category like
 * "chocolate-chip-cookies" can easily have zero other graded products
 * in Open Food Facts, while its broader parent "biscuits-and-cakes"
 * usually has plenty.
 */
const findAlternatives = asyncHandler(async (req, res) => {
  const { productName, grade, ingredients } = req.body || {};

  if (!grade || typeof grade !== "string") {
    throw ApiError.badRequest("A product grade (A-E) is required to find alternatives.");
  }

  let category = null;
  try {
    category = await resolveCategory(productName, Array.isArray(ingredients) ? ingredients : []);
  } catch (error) {
    console.error("[compare] resolveCategory failed:", error.response?.data || error.message);
    throw ApiError.serviceUnavailable(
      "Could not reach Open Food Facts to look up this product's category."
    );
  }

  if (!category) {
    return sendSuccess(res, {
      message: "Not enough information in this product's name or ingredients to find comparable alternatives.",
      data: { category: null, alternatives: [] },
    });
  }

  let alternatives = [];
  let usedCategory = category.specific;
  try {
    alternatives = await findBetterAlternatives({
      category: category.specific,
      currentGrade: grade,
      excludeName: productName,
    });

    // Specific category came up thin — try the broader one before
    // giving up, rather than showing "nothing found" when a perfectly
    // good comparison set exists one level up the category tree.
    if (alternatives.length < 2 && category.broad) {
      const broaderResults = await findBetterAlternatives({
        category: category.broad,
        currentGrade: grade,
        excludeName: productName,
      });
      if (broaderResults.length > alternatives.length) {
        alternatives = broaderResults;
        usedCategory = category.broad;
      }
    }
  } catch (error) {
    console.error("[compare] findBetterAlternatives failed:", error.response?.data || error.message);
    throw ApiError.serviceUnavailable(
      "Could not reach Open Food Facts to look up alternative products."
    );
  }

  return sendSuccess(res, {
    message: alternatives.length
      ? `Found ${alternatives.length} real alternative product(s).`
      : "No better-rated alternatives were found in this category on Open Food Facts.",
    data: { category: usedCategory, alternatives },
  });
});

module.exports = { findAlternatives };
