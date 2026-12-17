/**
 * Allergen matching helpers shared by personalization and the result
 * screen. Keeps the distinction between:
 *  - allergen present in an ingredient / "Contains" declaration
 *  - allergen named only in a "may contain" / cross-contact advisory
 *  - no matching allergen detected
 *  - insufficient label information
 */

// User-facing allergy label -> keywords used on labels (ingredient names
// and backend allergen group names).
export const ALLERGEN_ALIASES = {
  Peanuts: ['peanut', 'peanuts', 'groundnut', 'groundnuts'],
  'Tree Nuts': ['tree nut', 'tree nuts', 'nut', 'nuts', 'almond', 'walnut', 'cashew', 'pistachio', 'hazelnut', 'pecan', 'macadamia'],
  Dairy: ['milk', 'dairy', 'cheese', 'butter', 'cream', 'whey', 'casein', 'lactose', 'yogurt', 'ghee'],
  Gluten: ['wheat', 'gluten', 'barley', 'rye', 'malt', 'semolina', 'spelt'],
  Soy: ['soy', 'soya', 'soybean', 'soybeans'],
  Shellfish: ['shrimp', 'prawn', 'crab', 'lobster', 'shellfish', 'crustacean', 'crustaceans', 'mollusc', 'molluscs', 'mollusk'],
  Eggs: ['egg', 'eggs', 'albumin', 'ovalbumin'],
  Fish: ['fish', 'anchovy', 'tuna', 'salmon', 'cod', 'sardine'],
  Sesame: ['sesame', 'tahini'],
};

function escapeRegex(text) {
  return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Whole-word (plus plural) match, so "malt" does not match "maltodextrin". */
export function textMentionsAlias(text, alias) {
  if (!text || !alias) return false;
  const re = new RegExp(`\\b${escapeRegex(alias)}(?:s|es)?\\b`, 'i');
  return re.test(text);
}

export function textMentionsAny(text, keywords) {
  const lower = String(text || '').toLowerCase();
  return keywords.filter((kw) => textMentionsAlias(lower, kw));
}

export function aliasesForAllergy(allergy) {
  return ALLERGEN_ALIASES[allergy] || [String(allergy || '').toLowerCase()];
}

function matchesList(allergy, items) {
  const aliases = aliasesForAllergy(allergy);
  return (items || []).some((item) => {
    const low = String(item || '').toLowerCase();
    return aliases.some((alias) => low === alias || low.includes(alias) || textMentionsAlias(low, alias));
  });
}

/**
 * Match the user's declared allergies against the structured allergen
 * assessment (parsed_label.allergen_info) and ingredient list.
 *
 * Returns:
 *   {
 *     ingested: [...],    // in ingredient list / "Contains" declaration
 *     mayContain: [...],  // only in advisory / cross-contact text
 *     status, ingredientListFound, advisoryFound
 *   }
 */
export function matchUserAllergies(userAllergies, parsed) {
  const allergies = userAllergies || [];
  const info = parsed?.allergen_info || null;
  const ingredientsText = (parsed?.ingredients || []).join(', ');
  const declared = info?.declared || [];
  const fromIngredients = info?.from_ingredients || [];
  const mayContain = info?.may_contain || [];
  const flatAllergens = parsed?.allergens || [];

  const ingested = [];
  const advisory = [];

  allergies.forEach((allergy) => {
    const aliases = aliasesForAllergy(allergy);
    const ingredientHit = aliases.some((alias) => textMentionsAlias(ingredientsText, alias));
    // Parsed allergens may include may-contain entries; use the flat list
    // only as a legacy fallback when structured allergen_info is absent.
    const legacyHit = !info && (
      aliases.some((alias) => flatAllergens.some((a) => String(a).toLowerCase().includes(alias)))
      || aliases.some((alias) => textMentionsAlias(flatAllergens.join(' '), alias))
    );
    const listHit = matchesList(allergy, declared)
      || matchesList(allergy, fromIngredients)
      || legacyHit;

    if (ingredientHit || listHit) {
      ingested.push(allergy);
    } else if (matchesList(allergy, mayContain)) {
      advisory.push(allergy);
    }
  });

  const status = info?.status
    || (parsed?.ingredients?.length ? 'no_match_detected' : (flatAllergens.length ? 'contains' : 'insufficient'));

  return {
    ingested,
    mayContain: advisory,
    status,
    ingredientListFound: info ? !!info.ingredient_list_found : (parsed?.ingredients || []).length > 0,
    advisoryFound: info ? !!info.advisory_found : false,
  };
}

/**
 * Build the interface status for the allergen screen.
 * Wording is intentionally cautious: absence of a detected allergen
 * ingredient is never presented as guaranteed allergen-free safety.
 */
export function buildAllergenStatus(userAllergies, parsed) {
  const allergies = userAllergies || [];
  if (allergies.length === 0) return null;

  const m = matchUserAllergies(allergies, parsed);
  const list = allergies.join(', ');

  if (m.ingested.length > 0) {
    return {
      tone: 'danger',
      titleKey: 'result_signalConflict',
      bodyKey: 'r_allergy_contains',
      vars: { allergen: m.ingested.join(', ') },
      conflict: true,
    };
  }
  if (m.mayContain.length > 0) {
    return {
      tone: 'danger',
      titleKey: 'result_signalCrossContact',
      bodyKey: 'result_signalCrossContactBody',
      vars: { allergen: m.mayContain.join(', ') },
      conflict: true,
    };
  }
  if (m.status === 'insufficient') {
    return {
      tone: 'warning',
      titleKey: 'result_signalInsufficient',
      bodyKey: 'result_signalInsufficientBody',
      vars: { list },
      conflict: false,
    };
  }
  if (m.advisoryFound) {
    return {
      tone: 'warning',
      titleKey: 'result_signalNoMatch',
      bodyKey: 'result_signalNoMatchAdvisory',
      vars: { list },
      conflict: false,
    };
  }
  return {
    tone: 'neutral',
    titleKey: 'result_signalNoMatch',
    bodyKey: 'result_signalNoMatchBody',
    vars: { list },
    conflict: false,
  };
}
