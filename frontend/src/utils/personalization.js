/**
 * Personalized "Match Score" engine.
 *
 * Takes the user's full health profile — age, life stage, health goal,
 * diet style, allergies, and each health condition's SEVERITY (not
 * just its presence) — and a scan result, and produces a 0-100 score
 * for how well THIS product fits THIS person, with a reason for every
 * point gained or lost, AND the exact point value of each factor.
 *
 * Every reason is returned as a translation KEY plus its variables
 * (`{ key, vars }`), never as fixed English text, so the interface can
 * show it in the selected language. `text` is still provided in
 * English for the NutriBot context sent to the backend.
 *
 * Fully deterministic and rule-based (no ML, no hidden weights).
 * Condition severity comes from clinicalThresholds.js, which is built
 * on standard AHA/ADA/NCEP/WHO reference ranges — see that file for
 * sources. A condition's penalty scales with its severity tier via
 * SEVERITY_WEIGHT (mild x1.0, moderate x1.5, severe x2.2).
 */

import { SEVERITY_WEIGHT, CHILD_AGE_CUTOFF, SENIOR_AGE_CUTOFF } from './clinicalThresholds';
import { aliasesForAllergy, textMentionsAlias } from './allergenMatch';
import { translate } from '../i18n';

const VEGAN_CONFLICT_KEYWORDS = [
  'milk', 'dairy', 'cheese', 'butter', 'cream', 'whey', 'casein', 'ghee', 'honey',
  'egg', 'gelatin', 'gelatine', 'meat', 'chicken', 'beef', 'pork', 'fish', 'shrimp', 'lard',
];
const VEGETARIAN_CONFLICT_KEYWORDS = [
  'meat', 'chicken', 'beef', 'pork', 'fish', 'shrimp', 'prawn', 'crab', 'lobster', 'gelatin', 'gelatine', 'lard',
];
const JAIN_EXTRA_CONFLICT_KEYWORDS = ['onion', 'garlic', 'potato'];
const HALAL_CONFLICT_KEYWORDS = ['pork', 'bacon', 'ham', 'lard', 'gelatin', 'gelatine', 'alcohol', 'wine', 'beer', 'rum'];
const KOSHER_CONFLICT_KEYWORDS = ['pork', 'bacon', 'ham', 'lard', 'shrimp', 'prawn', 'crab', 'lobster', 'shellfish'];
const PESCATARIAN_CONFLICT_KEYWORDS = ['meat', 'chicken', 'beef', 'pork', 'lard', 'gelatin', 'gelatine'];
const PALEO_CONFLICT_KEYWORDS = ['sugar', 'corn syrup', 'wheat', 'flour', 'oats', 'rice', 'legume', 'peanut', 'soy', 'dairy', 'milk'];

// Ingredients commonly flagged high-FODMAP by Monash University's Low
// FODMAP research — relevant for users with IBS/digestive sensitivity.
const FODMAP_KEYWORDS = [
  'high-fructose corn syrup', 'high fructose corn syrup', 'sorbitol', 'mannitol',
  'xylitol', 'inulin', 'chicory root', 'onion powder', 'garlic powder', 'honey',
];

// Phosphate additives are a specific concern for chronic kidney disease.
const PHOSPHATE_ADDITIVE_KEYWORDS = ['phosphate', 'phosphoric acid'];

// CDC/FDA pregnancy food-safety guidance.
const PREGNANCY_UNSAFE_KEYWORDS = ['unpasteurized', 'raw milk'];
const PREGNANCY_DELI_KEYWORDS = ['deli meat', 'hot dog', 'lunch meat', 'cold cut'];
const PREGNANCY_HIGH_MERCURY_FISH = ['shark', 'swordfish', 'king mackerel', 'tilefish', 'bigeye tuna'];
const PREGNANCY_ALCOHOL_KEYWORDS = ['alcohol', 'wine', 'beer', 'rum', 'whiskey', 'vodka'];

// Translation keys for the "Why This Differs For You" category tags.
export const FACTOR_CATEGORY_KEYS = {
  allergy: 'cat_allergy',
  condition: 'cat_condition',
  lifestage: 'cat_lifestage',
  goal: 'cat_goal',
  age: 'cat_age',
  diet: 'cat_diet',
};

// Kept for backwards compatibility with anything still importing the
// old English map; the screens use FACTOR_CATEGORY_KEYS instead.
export const FACTOR_CATEGORY_LABELS = {
  allergy: 'Allergy Safety',
  condition: 'Health Condition',
  lifestage: 'Life Stage Safety',
  goal: 'Health Goal',
  age: 'Age-Based Guidance',
  diet: 'Diet Preference',
};

/** Level keys — the screens translate these. */
export const MATCH_LEVEL_KEYS = {
  'Not Safe For You': 'level_notSafe',
  'Excellent Match': 'level_excellent',
  'Good Match': 'level_good',
  'Fair Match': 'level_fair',
  'Poor Match': 'level_poor',
  'Not Recommended': 'level_notRecommended',
  Unavailable: 'level_unavailable',
};

function textIncludesAny(text, keywords) {
  const lower = (text || '').toLowerCase();
  return keywords.filter((kw) => lower.includes(kw));
}

// A nutrient that was not detected is `null`/`undefined`/`NaN`.
// Missing values are NEVER treated as 0: a rule that needs a nutrient
// is skipped when that nutrient is unknown.
function hasNum(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

function num(value) {
  return hasNum(value) ? value : 0;
}

/**
 * @param {object} profile - result of getProfile().
 * @param {object} result - scan result from uploadFoodLabel().
 * @returns {{
 *   score:number, level:string, unsafe:boolean,
 *   positives:Array<{key:string,vars?:object,text:string}>,
 *   negatives:Array<{key:string,vars?:object,text:string}>,
 *   factors: Array<{key:string,vars?:object,text:string,points:number,category:string,sentiment:string}>
 * }}
 */
export function computePersonalizedMatch(profile, result) {
  if (!profile || !result) {
    return { score: null, level: 'Unavailable', unsafe: false, positives: [], negatives: [], factors: [] };
  }

  const parsed = result.parsed_label || {};
  const features = result.ml_features || {};
  const ingredientsText = (parsed.ingredients || []).join(', ');
  const productAllergens = (parsed.allergens || []).join(', ').toLowerCase();

  const energy = hasNum(features.energy_100g) ? features.energy_100g : null;
  const fat = hasNum(features.fat_100g) ? features.fat_100g : null;
  const satFat = hasNum(features['saturated-fat_100g']) ? features['saturated-fat_100g'] : null;
  const sugars = hasNum(features.sugars_100g) ? features.sugars_100g : null;
  const fiber = hasNum(features.fiber_100g) ? features.fiber_100g : null;
  const protein = hasNum(features.proteins_100g) ? features.proteins_100g : null;
  const sodium = hasNum(features.sodium_100g) ? features.sodium_100g : null;
  const transFat = hasNum(features['trans-fat_100g']) ? features['trans-fat_100g'] : null;
  const carbs = hasNum(features.carbohydrates_100g) ? features.carbohydrates_100g : null;
  const addedSugar = hasNum(features.added_sugars_100g) ? features.added_sugars_100g : null;
  const knownNutrientCount = [energy, fat, satFat, sugars, fiber, protein, sodium, transFat, carbs]
    .filter((v) => v != null).length;

  let score = 100;
  const positives = [];
  const negatives = [];
  const factors = [];
  let unsafe = false;

  // points are always a positive magnitude; sentiment decides whether
  // they are added or subtracted.
  function applyFactor(key, vars, points, category, sentiment) {
    const signedPoints = sentiment === 'positive' ? Math.abs(points) : -Math.abs(points);
    score += signedPoints;
    const text = translate('en', key, vars);
    const reason = { key, vars: vars || {}, text };
    factors.push({ ...reason, points: signedPoints, category, sentiment });
    if (sentiment === 'positive') positives.push(reason);
    else negatives.push(reason);
  }

  // ---- 1. Allergy safety (dominates everything else) ----
  // Use the structured allergen assessment when present so an explicit
  // ingredient/Contains match is kept separate from a may-contain /
  // cross-contact warning.
  const allergenInfo = parsed.allergen_info || null;
  const positiveAllergens = allergenInfo
    ? [...(allergenInfo.declared || []), ...(allergenInfo.from_ingredients || [])]
    : (parsed.allergens || []);
  const mayContainAllergens = allergenInfo ? (allergenInfo.may_contain || []) : [];
  const userAllergies = profile.allergies || [];
  const matchedAllergens = [];
  const matchedMayContain = [];
  userAllergies.forEach((allergy) => {
    const aliases = aliasesForAllergy(allergy);
    const foundInDeclared = aliases.some((alias) =>
      positiveAllergens.some((a) => {
        const low = String(a).toLowerCase();
        return low.includes(alias) || textMentionsAlias(low, alias);
      })
    );
    const foundInIngredients = aliases.some((alias) =>
      textMentionsAlias(ingredientsText, alias)
    );
    const foundInAdvisory = aliases.some((alias) =>
      mayContainAllergens.some((a) => {
        const low = String(a).toLowerCase();
        return low.includes(alias) || textMentionsAlias(low, alias);
      })
    );
    if (foundInDeclared || foundInIngredients) {
      matchedAllergens.push(allergy);
    } else if (foundInAdvisory) {
      matchedMayContain.push(allergy);
    }
  });
  if (matchedAllergens.length > 0 || matchedMayContain.length > 0) {
    unsafe = true;
    const capPoints = score - Math.min(score, 12);
    score = Math.min(score, 12);
    let remaining = Math.round(capPoints);
    matchedAllergens.forEach((a) => {
      const key = 'r_allergy_contains';
      const text = translate('en', key, { allergen: a });
      negatives.push({ key, vars: { allergen: a }, text });
      factors.push({ key, vars: { allergen: a }, text, points: -remaining, category: 'allergy', sentiment: 'negative' });
      remaining = 0;
    });
    matchedMayContain.forEach((a) => {
      const key = 'r_allergy_mayContain';
      const text = translate('en', key, { allergen: a });
      negatives.push({ key, vars: { allergen: a }, text });
      factors.push({ key, vars: { allergen: a }, text, points: -remaining, category: 'allergy', sentiment: 'negative' });
      remaining = 0;
    });
  }

  // ---- 2. Lactose intolerance (softer than a true dairy allergy) ----
  const conditions = profile.diseases || [];
  if (conditions.includes('Lactose Intolerance') && textIncludesAny(ingredientsText, ['milk', 'dairy', 'cream', 'whey', 'lactose']).length) {
    applyFactor('r_lactose_dairy', null, 12, 'condition', 'negative');
  }

  // ---- 3. Health condition penalties, scaled by severity ----
  const details = profile.conditionDetails || {};
  const weightFor = (name) => SEVERITY_WEIGHT[details[name]?.severity] ?? SEVERITY_WEIGHT.moderate;

  if (conditions.includes('Diabetes') && sugars != null) {
    const w = weightFor('Diabetes');
    if (sugars > 22.5) {
      applyFactor('r_diabetes_very_high_sugar', null, Math.round(20 * w), 'condition', 'negative');
    } else if (sugars > 5) {
      applyFactor('r_diabetes_moderate_sugar', null, Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('r_diabetes_low_sugar', null, 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('Blood Pressure') && sodium != null) {
    const w = weightFor('Blood Pressure');
    if (sodium > 1.2) {
      applyFactor('r_bp_high_sodium', null, Math.round(20 * w), 'condition', 'negative');
    } else if (sodium > 0.3) {
      applyFactor('r_bp_moderate_sodium', null, Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('r_bp_low_sodium', null, 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('High Cholesterol') && satFat != null) {
    const w = weightFor('High Cholesterol');
    if (satFat > 5) {
      applyFactor('r_chol_very_high_satfat', null, Math.round(20 * w), 'condition', 'negative');
    } else if (satFat > 1.5) {
      applyFactor('r_chol_moderate_satfat', null, Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('r_chol_low_satfat', null, 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('Heart Disease')) {
    const w = weightFor('Heart Disease');
    if (transFat != null && transFat > 0) {
      applyFactor('r_heart_transfat', null, Math.round(25 * w), 'condition', 'negative');
    }
    if (sodium != null && sodium > 0.3) {
      applyFactor('r_heart_sodium', null, Math.round(12 * w), 'condition', 'negative');
    }
    if (satFat != null && satFat > 1.5) {
      applyFactor('r_heart_satfat', null, Math.round(10 * w), 'condition', 'negative');
    }
  }
  if (conditions.includes('Kidney Disease')) {
    const w = weightFor('Kidney Disease');
    if (sodium != null && sodium > 0.3) {
      applyFactor('r_kidney_sodium', null, Math.round(15 * w), 'condition', 'negative');
    }
    const phosphateHit = textIncludesAny(ingredientsText, PHOSPHATE_ADDITIVE_KEYWORDS);
    if (phosphateHit.length) {
      applyFactor('r_kidney_phosphate', null, Math.round(15 * w), 'condition', 'negative');
    }
    // Later CKD stages typically call for LOWER protein intake, the
    // opposite of a muscle-gain goal — flag the conflict.
    if (details['Kidney Disease']?.severity === 'severe' && protein != null && protein > 15) {
      applyFactor('r_kidney_protein', null, 10, 'condition', 'negative');
    }
  }
  if (conditions.includes('Thyroid')) {
    const thyroidType = details.Thyroid?.type;
    if (thyroidType === 'Hypothyroidism' && textIncludesAny(ingredientsText, ['soy', 'soya']).length > 0) {
      applyFactor('r_thyroid_soy', null, 10, 'condition', 'negative');
    }
  }
  if (conditions.includes('IBS')) {
    const w = weightFor('IBS');
    const fodmapHits = textIncludesAny(ingredientsText, FODMAP_KEYWORDS);
    if (fodmapHits.length) {
      applyFactor('r_ibs_fodmap', { ingredient: fodmapHits[0] }, Math.round(12 * w), 'condition', 'negative');
    }
  }

  // Obesity is auto-derived from BMI.
  if (profile.bmiSeverity && energy != null) {
    const w = SEVERITY_WEIGHT[profile.bmiSeverity] ?? 1.0;
    if (energy > 400) {
      applyFactor('r_bmi_calories', null, Math.round(12 * w), 'condition', 'negative');
    }
  }

  // ---- 4. Pregnancy / breastfeeding safety (CDC/FDA guidance) ----
  if (profile.lifeStage === 'pregnant' || profile.lifeStage === 'breastfeeding') {
    const stageKey = profile.lifeStage === 'pregnant' ? 'stage_pregnancy' : 'stage_breastfeeding';
    const label = translate('en', stageKey);
    const unsafeHit = textIncludesAny(ingredientsText, PREGNANCY_UNSAFE_KEYWORDS);
    const deliHit = textIncludesAny(ingredientsText, PREGNANCY_DELI_KEYWORDS);
    const mercuryHit = textIncludesAny(ingredientsText, PREGNANCY_HIGH_MERCURY_FISH);
    const alcoholHit = textIncludesAny(ingredientsText, PREGNANCY_ALCOHOL_KEYWORDS);
    if (unsafeHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 10);
      score = Math.min(score, 10);
      const key = 'r_preg_unpasteurized';
      negatives.push({ key, vars: { stage: label }, text: translate('en', key, { stage: label }) });
      factors.push({ key, vars: { stage: label }, text: translate('en', key, { stage: label }), points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (mercuryHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 15);
      score = Math.min(score, 15);
      const key = 'r_preg_mercury';
      const vars = { fish: mercuryHit[0], stage: label };
      negatives.push({ key, vars, text: translate('en', key, vars) });
      factors.push({ key, vars, text: translate('en', key, vars), points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (alcoholHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 10);
      score = Math.min(score, 10);
      const key = 'r_preg_alcohol';
      negatives.push({ key, vars: { stage: label }, text: translate('en', key, { stage: label }) });
      factors.push({ key, vars: { stage: label }, text: translate('en', key, { stage: label }), points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (deliHit.length) {
      applyFactor('r_preg_deli', { stage: label }, 20, 'lifestage', 'negative');
    }
  }

  // ---- 5. Health goal alignment ----
  const goal = profile.fitnessGoal || 'General Health';
  if (goal === 'Weight Loss') {
    if (energy != null && energy > 400) {
      applyFactor('r_goal_high_calorie_wl', null, 15, 'goal', 'negative');
    }
    if (sugars != null && sugars > 22.5) {
      applyFactor('r_goal_high_sugar_wl', null, 10, 'goal', 'negative');
    }
    if (fiber != null && fiber >= 3) {
      applyFactor('r_goal_fiber_wl', null, 8, 'goal', 'positive');
    }
    if (protein != null && protein >= 10) {
      applyFactor('r_goal_protein_wl', null, 5, 'goal', 'positive');
    }
  } else if (goal === 'Muscle Gain') {
    if (protein != null && protein >= 15) {
      applyFactor('r_goal_high_protein_mg', null, 15, 'goal', 'positive');
    } else if (protein != null && protein < 5) {
      applyFactor('r_goal_low_protein_mg', null, 10, 'goal', 'negative');
    }
  } else if (goal === 'Maintain Weight') {
    if (energy != null && sugars != null && fat != null && energy <= 400 && sugars <= 22.5 && fat <= 17.5) {
      applyFactor('r_goal_balanced', null, 8, 'goal', 'positive');
    }
  } else {
    // General Health
    if (fiber != null && fiber >= 3) {
      applyFactor('r_goal_fiber_good', null, 5, 'goal', 'positive');
    }
    if (sugars != null && sugars > 22.5) {
      applyFactor('r_goal_high_sugar', null, 8, 'goal', 'negative');
    }
    if (satFat != null && satFat > 5) {
      applyFactor('r_goal_high_satfat', null, 8, 'goal', 'negative');
    }
  }

  // ---- 6. Age-based adjustments ----
  const age = typeof profile.age === 'number' ? profile.age : null;
  if (age != null && age < CHILD_AGE_CUTOFF && sugars != null && sugars > 15) {
    applyFactor('r_age_child_sugar', null, 10, 'age', 'negative');
  }
  if (age != null && age >= SENIOR_AGE_CUTOFF && sodium != null && sodium > 0.6) {
    applyFactor('r_age_senior_sodium', null, 8, 'age', 'negative');
  }

  // ---- 7. Diet preference conflicts ----
  const diet = profile.dietaryPreference;
  const dietLabel = diet ? translate('en', `diet_${DIET_KEY_SUFFIX[diet] || 'vegetarian'}`) : '';
  if (diet === 'Vegan') {
    const hits = textIncludesAny(ingredientsText, VEGAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_vegan_conflict', { ingredient: hits[0] }, 25, 'diet', 'negative');
    } else {
      applyFactor('r_diet_vegan_ok', null, 4, 'diet', 'positive');
    }
  } else if (diet === 'Vegetarian' || diet === 'Eggetarian') {
    const hits = textIncludesAny(ingredientsText, VEGETARIAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_veg_conflict', { ingredient: hits[0], diet: dietLabel }, 25, 'diet', 'negative');
    } else {
      applyFactor('r_diet_veg_ok', { diet: dietLabel }, 4, 'diet', 'positive');
    }
  } else if (diet === 'Jain') {
    const meatHits = textIncludesAny(ingredientsText, VEGETARIAN_CONFLICT_KEYWORDS);
    const rootHits = textIncludesAny(ingredientsText, JAIN_EXTRA_CONFLICT_KEYWORDS);
    if (meatHits.length) {
      applyFactor('r_diet_veg_conflict', { ingredient: meatHits[0], diet: dietLabel }, 25, 'diet', 'negative');
    }
    if (rootHits.length) {
      applyFactor('r_diet_jain_root', { ingredient: rootHits[0] }, 15, 'diet', 'negative');
    }
    if (!meatHits.length && !rootHits.length) {
      applyFactor('r_diet_jain_ok', null, 4, 'diet', 'positive');
    }
  } else if (diet === 'Pescatarian') {
    const hits = textIncludesAny(ingredientsText, PESCATARIAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_pesc_conflict', { ingredient: hits[0] }, 25, 'diet', 'negative');
    } else {
      applyFactor('r_diet_pesc_ok', null, 4, 'diet', 'positive');
    }
  } else if (diet === 'Halal') {
    const hits = textIncludesAny(ingredientsText, HALAL_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_halal_conflict', { ingredient: hits[0] }, 25, 'diet', 'negative');
    } else {
      applyFactor('r_diet_halal_ok', null, 4, 'diet', 'positive');
    }
  } else if (diet === 'Kosher') {
    const hits = textIncludesAny(ingredientsText, KOSHER_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_kosher_conflict', { ingredient: hits[0] }, 25, 'diet', 'negative');
    } else {
      applyFactor('r_diet_kosher_ok', null, 4, 'diet', 'positive');
    }
  } else if (diet === 'Keto') {
    // Net carbs = total carbohydrates - dietary fibre (per 100 g values).
    // If carbohydrates were not detected, Keto suitability is unknown —
    // do not treat a missing value as 0 g and do not award a bonus.
    if (carbs != null) {
      const fibreKnown = fiber != null;
      const netCarbs = carbs - (fibreKnown ? fiber : 0);
      if (netCarbs > 10) {
        applyFactor('r_diet_keto_high', null, 15, 'diet', 'negative');
      } else if (fibreKnown) {
        applyFactor('r_diet_keto_ok', null, 8, 'diet', 'positive');
      }
      // carbs present, fibre unknown, netCarbs <= 10: cannot confirm the
      // fibre subtraction, so no positive or negative Keto claim is made.
    }
  } else if (diet === 'Paleo') {
    const hits = textIncludesAny(ingredientsText, PALEO_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor('r_diet_paleo_conflict', { ingredient: hits[0] }, 15, 'diet', 'negative');
    } else {
      applyFactor('r_diet_paleo_ok', null, 4, 'diet', 'positive');
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  // Separate suitability dimensions from the single additive score.  The
  // underlying factor points do not change; these fields make clear which
  // kind of issue produced a warning and keep general quality visible
  // separately from diet, goal, allergen and medical-condition fit.
  const statusForCategory = (category, emptyStatus, positiveStatus, negativeStatus) => {
    const categoryFactors = factors.filter((f) => f.category === category);
    if (categoryFactors.length === 0) return emptyStatus;
    if (categoryFactors.some((f) => f.sentiment === 'negative')) return negativeStatus;
    return positiveStatus;
  };

  const dimensions = {
    generalQuality: {
      score: typeof result.analysis?.general_score === 'number' ? result.analysis.general_score : null,
      grade: result.analysis?.nutrition_grade ?? null,
    },
    diet: {
      label: diet || null,
      status: diet
        ? statusForCategory('diet', 'unknown', 'suitable', 'conflict')
        : 'not_applicable',
    },
    healthGoal: {
      label: goal,
      status: statusForCategory('goal', 'unknown', 'aligned', 'conflict'),
    },
    allergens: {
      status: (profile.allergies || []).length === 0
        ? 'not_applicable'
        : unsafe
          ? 'conflict'
          : allergenInfo?.status === 'insufficient'
            ? 'uncertain'
            : 'no_match_detected',
      conflicts: [...matchedAllergens, ...matchedMayContain],
    },
    conditions: {
      label: conditions.length ? conditions.join(', ') : null,
      status: conditions.length
        ? statusForCategory('condition', 'unknown', 'aligned', 'warning')
        : 'not_applicable',
    },
  };

  // A major selected-diet conflict is a constraint, not a tradeable
  // deduction.  Without this cap, unrelated nutrient/goal bonuses can lift
  // the score back into "Excellent" (for example Keto -15 plus fiber +8
  // and protein +5 gives 98/100).  Keep every factor weight exactly as-is
  // and cap the final personal score at 49, the Fair-Match region below
  // the neutral 50 mark, so a serious conflict cannot be hidden.
  const majorDietConflict = factors.find(
    (f) => f.category === 'diet' && f.sentiment === 'negative' && Math.abs(f.points) >= 15
  );
  let scoreCap = null;
  let capReason = null;
  if (!unsafe && majorDietConflict) {
    scoreCap = 49;
    capReason = majorDietConflict.key;
    score = Math.min(score, scoreCap);
  }

  let level = 'Fair Match';
  if (unsafe) level = 'Not Safe For You';
  else if (score >= 85) level = 'Excellent Match';
  else if (score >= 65) level = 'Good Match';
  else if (score >= 45) level = 'Fair Match';
  else if (score >= 25) level = 'Poor Match';
  else level = 'Not Recommended';

  // Keep the headline match level consistent with high-impact warnings:
  // any active major warning caps the wording at Fair Match, even when
  // other positive factors pushed the numeric score higher.
  const hasMajorWarning = factors.some(
    (f) => f.sentiment === 'negative' && Math.abs(f.points) >= 15
  );
  if (!unsafe && hasMajorWarning) {
    const order = ['Not Recommended', 'Poor Match', 'Fair Match', 'Good Match', 'Excellent Match'];
    if (order.indexOf(level) > order.indexOf('Fair Match')) {
      level = 'Fair Match';
    }
  }

  // With no readable nutrient value at all there is no personal score to
  // report — a base-100 score would be invented data.
  if (knownNutrientCount === 0 && !unsafe) {
    score = null;
    level = 'Unavailable';
  }

  // Sort factors by absolute point impact (largest first) so the
  // "Why This Differs For You" list leads with what moved the score most.
  factors.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));

  return { score, level, unsafe, positives, negatives, factors, scoreCap, capReason, dimensions };
}

// Diet value → translation key suffix, used for the reason text above.
export const DIET_KEY_SUFFIX = {
  Vegetarian: 'vegetarian',
  Vegan: 'vegan',
  Jain: 'jain',
  Eggetarian: 'eggetarian',
  'Non-Vegetarian': 'nonveg',
  Pescatarian: 'pescatarian',
  Halal: 'halal',
  Kosher: 'kosher',
  Keto: 'keto',
  Paleo: 'paleo',
};

/**
 * Runs a real, branded alternative product (from Open Food Facts, via
 * findAlternatives()) through the SAME personalization engine used
 * for the user's own scanned product.
 */
export function countKnown(features) {
  return Object.values(features || {}).filter(hasNum).length;
}

export function personalizeAlternative(profile, alternative) {
  const asResult = {
    parsed_label: {
      ingredients: alternative.ingredients || [],
      allergens: alternative.allergens || [],
    },
    ml_features: {
      energy_100g: alternative.energy_100g,
      fat_100g: alternative.fat_100g,
      'saturated-fat_100g': alternative.saturatedFat_100g,
      carbohydrates_100g: alternative.carbohydrates_100g,
      sugars_100g: alternative.sugars_100g,
      fiber_100g: alternative.fiber_100g,
      proteins_100g: alternative.protein_100g,
      sodium_100g: alternative.sodium_100g,
    },
  };

  return {
    ...alternative,
    personalizedMatch: computePersonalizedMatch(profile, asResult),
  };
}

/**
 * True when a personalized match reflects a genuine DIET conflict
 * (not just a minor point deduction).
 */
export function hasDietConflict(personalizedMatch) {
  return (personalizedMatch?.factors || []).some(
    (f) => f.category === 'diet' && f.sentiment === 'negative' && Math.abs(f.points) >= 15
  );
}
