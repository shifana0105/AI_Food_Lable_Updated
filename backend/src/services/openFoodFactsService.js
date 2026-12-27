const axios = require("axios");
const { env } = require("../config/env");

/**
 * Open Food Facts client — real, branded product data for the
 * "Find Better Alternatives" comparison feature.
 *
 * ALL comparisons in this app use genuine products from Open Food
 * Facts (openfoodfacts.org), a free, open, collaborative database of
 * 3M+ real-world branded food products. Nothing here is fabricated —
 * every alternative returned is a product that actually exists on
 * store shelves, with its real brand name, real Nutri-Score, and real
 * nutrition values as reported to Open Food Facts.
 *
 * Two endpoints are combined deliberately:
 *   1. The legacy v1 text-search endpoint (/cgi/search.pl) — the only
 *      OFF endpoint that supports free-text search by product name.
 *      It's officially documented as still supported "for years to
 *      come" even though new integrations are steered toward
 *      structured search; we use it ONLY to resolve which product
 *      category the scanned item belongs to.
 *   2. The modern v2 structured search endpoint (/api/v2/search) —
 *      used for the actual alternatives query, filtered by category
 *      and sorted by popularity (unique_scans_n), which surfaces real,
 *      widely-recognized branded products rather than obscure/
 *      incomplete database entries.
 *
 * Per Open Food Facts' usage policy, every request identifies this
 * app with a descriptive User-Agent header.
 */

const client = axios.create({
  timeout: env.openFoodFactsTimeoutMs,
  headers: { "User-Agent": env.openFoodFactsUserAgent },
});

const GRADE_RANK = { a: 1, b: 2, c: 3, d: 4, e: 5 };
const SEARCH_GRADE_ORDER = ["a", "b", "c", "d", "e"];
const SEARCH_FIELDS =
  "code,product_name,brands,image_url,image_small_url,nutrition_grades," +
  "nutriments,quantity,ingredients_text,ingredients_text_en,allergens_tags,traces_tags";

function normalizeGrade(raw) {
  if (!raw || typeof raw !== "string") return null;
  const g = raw.trim().toLowerCase();
  return GRADE_RANK[g] ? g : null;
}

function brandsToString(brands) {
  if (Array.isArray(brands)) {
    return brands
      .map((b) => String(b || "").replace(/^[a-z]{2}:/i, "").trim())
      .filter(Boolean)
      .join(", ");
  }
  return typeof brands === "string" ? brands : "";
}

function categoriesFromHit(product) {
  if (Array.isArray(product?.categories)) return product.categories;
  if (Array.isArray(product?.categories_tags)) return product.categories_tags;
  return [];
}

async function searchWithSearchApi({ q, pageSize, sortBy, fields }) {
  const params = { q, page_size: pageSize };
  if (sortBy) params.sort_by = sortBy;
  if (fields) params.fields = fields;
  const { data } = await client.get(env.openFoodFactsSearchApiUrl, { params });
  if (!data || !Array.isArray(data.hits)) {
    throw new Error("Open Food Facts search API returned an unexpected response shape.");
  }
  return data.hits;
}

async function searchLegacyText(query) {
  const { data } = await client.get(`${env.openFoodFactsBaseUrl}/cgi/search.pl`, {
    params: {
      search_terms: query,
      search_simple: 1,
      action: "process",
      json: 1,
      page_size: 5,
      fields: "categories_tags,product_name",
    },
  });
  if (!data || !Array.isArray(data.products)) {
    throw new Error("Open Food Facts legacy search returned an unexpected response shape.");
  }
  return data.products;
}

async function searchLegacyStructured(params) {
  const { data } = await client.get(`${env.openFoodFactsBaseUrl}/api/v2/search`, {
    params,
  });
  if (!data || !Array.isArray(data.products)) {
    throw new Error("Open Food Facts v2 search returned an unexpected response shape.");
  }
  return data.products;
}

// A local, curated keyword→category map is the PRIMARY category
// resolution method — not the legacy full-text search. Reasoning:
// the legacy endpoint (/cgi/search.pl) is explicitly documented by
// Open Food Facts as discouraged for new integrations, its ranking
// behavior can't be verified or unit-tested from here, and every call
// to it is a network round-trip that can fail independently of our
// own code. Most packaged foods fall into a fairly small set of
// predictable categories, so a keyword list resolves the common case
// instantly, deterministically, and with zero network dependency —
// the external search is now only a fallback for names/ingredients
// that don't match anything on this list.
// Tags are real, verified Open Food Facts category taxonomy entries.
const CATEGORY_KEYWORD_MAP = [
  { keywords: ["chocolate bar", "cocoa butter", "cocoa solids", "chocolate"], tag: "en:chocolates", broad: "en:sugary-snacks" },
  { keywords: ["cookie", "biscuit"], tag: "en:biscuits-and-cakes", broad: "en:sugary-snacks" },
  { keywords: ["cereal", "muesli", "granola", "oats", "oatmeal"], tag: "en:breakfast-cereals", broad: "en:cereals-and-potatoes" },
  { keywords: ["chip", "crisp", "crisps"], tag: "en:crisps", broad: "en:salty-snacks" },
  { keywords: ["yogurt", "yoghurt"], tag: "en:yogurts", broad: "en:dairies" },
  { keywords: ["cheese"], tag: "en:cheeses", broad: "en:dairies" },
  { keywords: ["bread", "toast", "bun"], tag: "en:breads", broad: "en:cereals-and-potatoes" },
  { keywords: ["juice"], tag: "en:fruit-juices", broad: "en:beverages" },
  { keywords: ["soda", "cola", "soft drink", "carbonated"], tag: "en:sodas", broad: "en:beverages" },
  { keywords: ["protein powder", "whey protein", "protein shake", "protein bar", "protein"], tag: "en:protein-supplements", broad: "en:beverages" },
  { keywords: ["milk powder", "milk"], tag: "en:milks", broad: "en:dairies" },
  { keywords: ["candy", "sweet", "gummy", "gummies"], tag: "en:candies", broad: "en:sugary-snacks" },
  { keywords: ["pasta", "noodle", "spaghetti", "macaroni"], tag: "en:pastas", broad: "en:cereals-and-potatoes" },
  { keywords: ["rice"], tag: "en:rices", broad: "en:cereals-and-potatoes" },
  { keywords: ["sauce", "ketchup", "mayonnaise", "dressing"], tag: "en:sauces", broad: "en:groceries" },
  { keywords: ["ice cream", "sorbet"], tag: "en:ice-creams-and-sorbets", broad: "en:sugary-snacks" },
  { keywords: ["chocolate spread", "nut butter", "peanut butter"], tag: "en:spreads", broad: "en:groceries" },
  { keywords: ["butter", "margarine"], tag: "en:fats", broad: "en:groceries" },
  { keywords: ["honey"], tag: "en:honeys", broad: "en:sugary-snacks" },
  { keywords: ["jam", "preserve", "marmalade"], tag: "en:jams", broad: "en:groceries" },
  { keywords: ["energy drink"], tag: "en:energy-drinks", broad: "en:beverages" },
  { keywords: ["tea"], tag: "en:teas", broad: "en:beverages" },
  { keywords: ["coffee"], tag: "en:coffees", broad: "en:beverages" },
  { keywords: ["chewing gum", "gum"], tag: "en:chewing-gums", broad: "en:sugary-snacks" },
  { keywords: ["granola bar", "cereal bar", "snack bar"], tag: "en:cereal-bars", broad: "en:snacks" },
  { keywords: ["soup", "broth"], tag: "en:soups", broad: "en:meals" },
  { keywords: ["pizza"], tag: "en:pizzas", broad: "en:meals" },
  { keywords: ["sausage", "salami", "ham", "bacon"], tag: "en:meats", broad: "en:meats-and-their-products" },
  { keywords: ["nuts", "almond", "cashew", "walnut", "pistachio"], tag: "en:nuts", broad: "en:snacks" },
  { keywords: ["popcorn"], tag: "en:popcorns", broad: "en:salty-snacks" },
  { keywords: ["pancake", "waffle"], tag: "en:breakfasts", broad: "en:meals" },
];

/**
 * Fast, local, deterministic category guess from keywords in the
 * product name and/or ingredients — the primary resolution path (see
 * comment on CATEGORY_KEYWORD_MAP above). Longer/more specific
 * keyword phrases are checked before shorter ones so "chocolate bar"
 * matches before the more generic "chocolate" would.
 * @returns {{tag: string, broad: string}|null}
 */
function guessCategoryFromKeywords(productName, ingredients) {
  const text = `${productName || ""} ${(ingredients || []).join(" ")}`.toLowerCase();
  const sortedMap = [...CATEGORY_KEYWORD_MAP].sort(
    (a, b) => Math.max(...b.keywords.map((k) => k.length)) - Math.max(...a.keywords.map((k) => k.length))
  );
  for (const entry of sortedMap) {
    if (entry.keywords.some((kw) => text.includes(kw))) {
      return { tag: entry.tag, broad: entry.broad };
    }
  }
  return null;
}

// Words too generic to usefully narrow a category search on their own.
const GENERIC_INGREDIENT_WORDS = new Set([
  "water", "salt", "sugar", "natural", "flavour", "flavouring", "flavor",
  "flavoring", "acid", "extract", "powder", "product", "products", "of",
  "which", "and", "or", "contains", "may", "trace", "traces",
]);

function looksLikeUsableWord(word) {
  const w = word.replace(/[^a-zA-Z]/g, "");
  if (w.length < 5) return false; // too short to be a meaningful search token
  if (GENERIC_INGREDIENT_WORDS.has(w.toLowerCase())) return false;
  // Real English words essentially never have 4+ consonants in a row —
  // a much stronger OCR-garbling signal than "has any vowel", which
  // would let through pure noise like "wtich" or "sll".
  if (/[^aeiouAEIOU]{4,}/.test(w)) return false;
  const vowelCount = (w.match(/[aeiouAEIOU]/g) || []).length;
  if (vowelCount / w.length < 0.25) return false; // too consonant-heavy to be real
  return true;
}

/**
 * Builds a search query from an ingredients list when the product
 * name itself wasn't usable. Takes the first couple of ingredient
 * words that pass a conservative sanity filter (see
 * looksLikeUsableWord) — enough for Open Food Facts' fuzzy text search
 * to find a plausible category, without feeding it obvious garbage
 * from a poor OCR read.
 */
function buildFallbackQueryFromIngredients(ingredients) {
  if (!Array.isArray(ingredients) || ingredients.length === 0) return "";

  const words = ingredients
    .join(" ")
    .split(/[\s,()]+/)
    .filter(looksLikeUsableWord)
    .slice(0, 3);

  return words.join(" ");
}

/**
 * Resolve the most likely Open Food Facts category for a product.
 * Returns { specific, broad } — the most specific tag to search
 * first, and a genuinely broader fallback tag to retry with if the
 * specific one turns up too few results (a very specific/rare
 * category can legitimately have too few products in Open Food Facts
 * to surface any real alternatives at all).
 *
 * Resolution order:
 *   1. Local keyword match against product name + ingredients (see
 *      CATEGORY_KEYWORD_MAP) — instant, deterministic, no network call.
 *   2. Open Food Facts' legacy text-search endpoint, as a fallback for
 *      names/ingredients the keyword list doesn't recognize.
 *
 * When the product name itself is missing or unusable (OCR often
 * can't reliably read a front-of-pack brand/product name — it ends up
 * as the generic "Unidentified Product" placeholder far more often
 * than the ingredients list fails entirely), both steps fall back to
 * the ingredients list: keyword matching checks ingredients directly,
 * and the network fallback searches using the first few
 * PLAUSIBLE-LOOKING words from ingredients (see looksLikeUsableWord)
 * rather than giving up. "Plausible-looking" is deliberately
 * conservative: a real ingredient word from an OCR read, even an
 * imperfect one, usually still contains a recognizable English stem;
 * this just filters out the most obviously unusable fragments.
 *
 * Returns null only when NEITHER the keyword map NOR the network
 * search yield anything usable — callers should treat that as "not
 * enough information to suggest alternatives" rather than guessing.
 */
async function resolveCategory(productName, ingredients = []) {
  const keywordMatch = guessCategoryFromKeywords(productName, ingredients);
  if (keywordMatch) {
    return { specific: keywordMatch.tag, broad: keywordMatch.broad || null };
  }

  let query = (productName || "").trim();
  if (!query || query.toLowerCase() === "unidentified product") {
    query = buildFallbackQueryFromIngredients(ingredients);
  }
  if (!query) return null;

  let products;
  try {
    products = await searchWithSearchApi({
      q: query,
      pageSize: 5,
      fields: "categories,product_name",
    });
  } catch (searchError) {
    console.warn(
      "[off] Search-a-licious category lookup failed; trying legacy text search:",
      searchError.response?.status || searchError.message
    );
    products = await searchLegacyText(query);
  }

  const tagCounts = new Map();

  products.forEach((p) => {
    categoriesFromHit(p).forEach((tag) => {
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    });
  });

  if (tagCounts.size === 0) return null;

  // Prefer tags with real consensus (appear in at least 2 of the top
  // matches) so a single fluke result can't dictate the category, then
  // among those prefer the most SPECIFIC tag (longest — OFF's category
  // taxonomy nests broad tags like "en:snacks" under narrower ones like
  // "en:chocolate-chip-cookies", and the narrower one is far more useful
  // for finding genuinely comparable products).
  const withConsensus = Array.from(tagCounts.entries()).filter(([, count]) => count >= 2);
  const pool = withConsensus.length > 0 ? withConsensus : Array.from(tagCounts.entries());

  const bySpecificity = [...pool].sort((a, b) => {
    if (b[0].length !== a[0].length) return b[0].length - a[0].length;
    return b[1] - a[1];
  });
  const byFrequency = [...tagCounts.entries()].sort((a, b) => b[1] - a[1]);

  return {
    specific: bySpecificity[0][0],
    // A genuinely broader fallback tag, distinct from the specific one —
    // if they'd be the same tag, there's no useful fallback to offer.
    broad: byFrequency[0][0] !== bySpecificity[0][0] ? byFrequency[0][0] : null,
  };
}

/**
 * Find real, branded alternative products in the same category that
 * are at least as healthy (by Nutri-Score) as the scanned product.
 * Returns enough raw data (ingredients, declared allergens, full
 * per-100g macros) for the CALLER to run its own personalization
 * matching against the user's profile — this function itself stays
 * profile-agnostic and only does grade-based pre-filtering, since
 * personalization logic already exists and is tested on the frontend
 * (utils/personalization.js) and shouldn't be duplicated here.
 *
 * @param {object} params
 * @param {string} params.category - Open Food Facts category tag (from resolveCategory)
 * @param {string} params.currentGrade - the scanned product's own grade, 'A'-'E' (any case)
 * @param {string} [params.excludeName] - scanned product's name, to avoid suggesting itself
 * @param {number} [params.limit]
 */
async function findBetterAlternatives({ category, currentGrade, excludeName, limit = 12 }) {
  if (!category) return [];

  const currentRank = GRADE_RANK[(currentGrade || "").toLowerCase()] || 5;

  const grades = SEARCH_GRADE_ORDER.slice(0, currentRank);
  const gradeQuery = ` AND nutrition_grades:(${grades.join(" OR ")})`;

  let products = [];
  try {
    products = await searchWithSearchApi({
      q: `categories:"${category}"${gradeQuery}`,
      pageSize: 40,
      sortBy: "-unique_scans_n",
      fields: SEARCH_FIELDS,
    });
  } catch (searchError) {
    console.warn(
      "[off] Search-a-licious alternatives query failed; retrying category-only:",
      searchError.response?.status || searchError.message
    );
    try {
      products = await searchWithSearchApi({
        q: `categories:"${category}"`,
        pageSize: 40,
        sortBy: "-unique_scans_n",
        fields: SEARCH_FIELDS,
      });
    } catch (categoryError) {
      console.warn(
        "[off] Search-a-licious category query failed; trying legacy v2 search:",
        categoryError.response?.status || categoryError.message
      );
      products = await searchLegacyStructured({
        categories_tags: category,
        fields:
          "code,product_name,brands,image_url,image_small_url,nutriscore_grade,nutrition_grades," +
          "nutriments,quantity,ingredients_text,allergens_tags,traces_tags",
        page_size: 40,
        sort_by: "unique_scans_n",
      });
    }
  }
  const excludeLower = (excludeName || "").trim().toLowerCase();

  const candidates = products
    .map((p) => {
      const grade = normalizeGrade(p.nutrition_grades || p.nutriscore_grade);
      const n = p.nutriments || {};
      const energy = n["energy-kcal_100g"] ?? n["energy-kcal"] ?? null;
      const fat = n.fat_100g ?? null;
      const satFat = n["saturated-fat_100g"] ?? null;
      const carbs = n.carbohydrates_100g ?? null;
      const sugars = n.sugars_100g ?? null;
      const fiber = n.fiber_100g ?? null;
      const sodium = n.sodium_100g ?? (n.salt_100g != null ? n.salt_100g / 2.5 : null);
      const protein = n.proteins_100g ?? null;

      // Ingredients: OFF's ingredients_text is one free-text block
      // (same as a real label), split into a list the same shape our
      // own OCR pipeline produces — so the SAME personalization code
      // that scans a photographed label's ingredients can run
      // unmodified against an OFF product's ingredients too.
      const ingredients = (p.ingredients_text || p.ingredients_text_en || "")
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      // Allergens: OFF tags them as "en:milk", "en:gluten", etc. —
      // strip the language prefix and title-case for a clean display
      // name, matching the plain-English allergen names our own
      // pipeline already uses (e.g. "Milk", "Tree Nuts").
      const allergens = [...(p.allergens_tags || []), ...(p.traces_tags || [])]
        .map((tag) => tag.replace(/^[a-z]{2}:/, "").replace(/-/g, " "))
        .map((s) => s.replace(/\b\w/g, (c) => c.toUpperCase()))
        .filter((v, i, arr) => arr.indexOf(v) === i);

      return {
        barcode: p.code || null,
        name: (p.product_name || p.product_name_en || "").trim(),
        brand: brandsToString(p.brands).split(",")[0].trim(),
        quantity: p.quantity || null,
        imageUrl:
          p.image_url || p.image_small_url || p.image_front_url || null,
        grade: grade ? grade.toUpperCase() : null,
        gradeRank: grade ? GRADE_RANK[grade] : null,
        energy_100g: energy,
        fat_100g: fat,
        saturatedFat_100g: satFat,
        carbohydrates_100g: carbs,
        sugars_100g: sugars,
        fiber_100g: fiber,
        sodium_100g: sodium,
        protein_100g: protein,
        ingredients,
        allergens,
      };
    })
    // Only the essentials are required for a meaningful comparison
    // card: a real name, brand, and Nutri-Score grade. Individual
    // nutrient values (and ingredients/allergens) are commonly
    // incomplete on real (crowdsourced) Open Food Facts entries —
    // requiring every single one of them to be present discards the
    // large majority of otherwise-valid candidates. Missing values
    // are rendered as "—" on the comparison screen and simply can't
    // be checked for a personalization conflict, rather than being
    // excluded outright.
    .filter((p) => p.name && p.brand && p.grade)
    .filter((p) => p.name.toLowerCase() !== excludeLower)
    .filter((p) => p.gradeRank <= currentRank)
    // Dedupe by name+brand (OFF sometimes has near-duplicate entries)
    .filter((p, index, arr) => arr.findIndex((o) => o.name === p.name && o.brand === p.brand) === index)
    .sort((a, b) => a.gradeRank - b.gradeRank);

  return candidates.slice(0, limit);
}

module.exports = { resolveCategory, findBetterAlternatives };
