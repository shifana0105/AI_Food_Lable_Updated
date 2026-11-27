/**
 * Personalized "Match Score" engine.
 *
 * Takes the user's full health profile — age, life stage, health goal,
 * diet style, allergies, and each health condition's SEVERITY (not
 * just its presence) — and a scan result, and produces a 0-100 score
 * for how well THIS product fits THIS person, with plain-English
 * reasons for every point gained or lost, AND the exact point value
 * of each factor (used to build the "Why This Differs For You"
 * itemized breakdown on the Result screen).
 *
 * Fully deterministic and rule-based (no ML, no hidden weights).
 * Condition severity comes from clinicalThresholds.js, which is built
 * on standard AHA/ADA/NCEP/WHO reference ranges — see that file for
 * sources. A condition's penalty scales with its severity tier via
 * SEVERITY_WEIGHT (mild x1.0, moderate x1.5, severe x2.2), so two
 * users with the same condition but different severity get
 * meaningfully different scores, not the same flat penalty.
 */

import { SEVERITY_WEIGHT, CHILD_AGE_CUTOFF, SENIOR_AGE_CUTOFF } from './clinicalThresholds';

// FDA's 9 major food allergens (FALCPA 2004 + sesame added by the
// FASTER Act, effective Jan 1 2023): milk, eggs, fish, crustacean
// shellfish, tree nuts, peanuts, wheat, soybeans, sesame.
const ALLERGEN_ALIASES = {
  Peanuts: ['peanut'],
  'Tree Nuts': ['tree nut', 'almond', 'walnut', 'cashew', 'pistachio', 'hazelnut', 'pecan', 'macadamia'],
  Dairy: ['milk', 'dairy', 'cheese', 'butter', 'cream', 'whey', 'casein', 'lactose', 'yogurt', 'ghee'],
  Gluten: ['wheat', 'gluten', 'barley', 'rye', 'malt'],
  Soy: ['soy', 'soya'],
  Shellfish: ['shrimp', 'prawn', 'crab', 'lobster', 'shellfish', 'mollusc', 'mollusk'],
  Eggs: ['egg'],
  Fish: ['fish', 'anchovy', 'tuna', 'salmon', 'cod', 'sardine'],
  Sesame: ['sesame', 'tahini'],
};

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

// Phosphate additives are a specific concern for chronic kidney disease
// (they're highly bioavailable and commonly hidden in processed food).
const PHOSPHATE_ADDITIVE_KEYWORDS = ['phosphate', 'phosphoric acid'];

// CDC/FDA pregnancy food-safety guidance: avoid unpasteurized dairy and
// deli/processed meats (listeria risk), high-mercury fish, and alcohol.
const PREGNANCY_UNSAFE_KEYWORDS = ['unpasteurized', 'raw milk'];
const PREGNANCY_DELI_KEYWORDS = ['deli meat', 'hot dog', 'lunch meat', 'cold cut'];
const PREGNANCY_HIGH_MERCURY_FISH = ['shark', 'swordfish', 'king mackerel', 'tilefish', 'bigeye tuna'];
const PREGNANCY_ALCOHOL_KEYWORDS = ['alcohol', 'wine', 'beer', 'rum', 'whiskey', 'vodka'];

// Human-readable category labels used by the "Why This Differs For
// You" breakdown on the Result screen.
export const FACTOR_CATEGORY_LABELS = {
  allergy: 'Allergy Safety',
  condition: 'Health Condition',
  lifestage: 'Life Stage Safety',
  goal: 'Health Goal',
  age: 'Age-Based Guidance',
  diet: 'Diet Preference',
};

function textIncludesAny(text, keywords) {
  const lower = (text || '').toLowerCase();
  return keywords.filter((kw) => lower.includes(kw));
}

function num(value) {
  return typeof value === 'number' && !Number.isNaN(value) ? value : 0;
}

/**
 * @param {object} profile - result of getProfile(), including the
 *   richer conditionDetails map and lifeStage described in
 *   OnboardingScreen.js.
 * @param {object} result - scan result from uploadFoodLabel().
 * @returns {{
 *   score:number, level:string, unsafe:boolean,
 *   positives:string[], negatives:string[],
 *   factors: Array<{text:string, points:number, category:string, sentiment:'positive'|'negative'}>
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

  const energy = num(features.energy_100g);
  const fat = num(features.fat_100g);
  const satFat = num(features['saturated-fat_100g']);
  const sugars = num(features.sugars_100g);
  const fiber = num(features.fiber_100g);
  const protein = num(features.proteins_100g);
  const sodium = num(features.sodium_100g);

  let score = 100;
  const positives = [];
  const negatives = [];
  const factors = [];
  let unsafe = false;

  // points should always be given as a positive magnitude; sentiment
  // controls whether it's applied as +points or -points to the score
  // and whether it's logged as a positive or negative factor.
  function applyFactor(text, points, category, sentiment) {
    const signedPoints = sentiment === 'positive' ? Math.abs(points) : -Math.abs(points);
    score += signedPoints;
    factors.push({ text, points: signedPoints, category, sentiment });
    if (sentiment === 'positive') positives.push(text);
    else negatives.push(text);
  }

  // ---- 1. Allergy safety (dominates everything else) ----
  const userAllergies = profile.allergies || [];
  const matchedAllergens = [];
  userAllergies.forEach((allergy) => {
    const aliases = ALLERGEN_ALIASES[allergy] || [allergy.toLowerCase()];
    const foundInDeclared = aliases.some((alias) => productAllergens.includes(alias));
    const foundInIngredients = aliases.some((alias) => ingredientsText.toLowerCase().includes(alias));
    if (foundInDeclared || foundInIngredients) {
      matchedAllergens.push(allergy);
    }
  });
  if (matchedAllergens.length > 0) {
    unsafe = true;
    const capPoints = score - Math.min(score, 12);
    score = Math.min(score, 12);
    matchedAllergens.forEach((a, i) => {
      const text = `Contains ${a} — you flagged this as an allergy`;
      negatives.push(text);
      factors.push({ text, points: i === 0 ? -Math.round(capPoints) : 0, category: 'allergy', sentiment: 'negative' });
    });
  }

  // ---- 2. Lactose intolerance (softer than a true dairy allergy) ----
  const conditions = profile.diseases || [];
  if (conditions.includes('Lactose Intolerance') && textIncludesAny(ingredientsText, ['milk', 'dairy', 'cream', 'whey', 'lactose']).length) {
    applyFactor('Contains dairy — you noted lactose intolerance', 12, 'condition', 'negative');
  }

  // ---- 3. Health condition penalties, scaled by severity ----
  const details = profile.conditionDetails || {};
  const weightFor = (name) => SEVERITY_WEIGHT[details[name]?.severity] ?? SEVERITY_WEIGHT.moderate;

  if (conditions.includes('Diabetes')) {
    const w = weightFor('Diabetes');
    if (sugars > 22.5) {
      applyFactor('Very high sugar — a concern with diabetes', Math.round(20 * w), 'condition', 'negative');
    } else if (sugars > 5) {
      applyFactor('Moderate sugar — monitor with diabetes', Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('Low sugar — diabetes-friendly', 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('Blood Pressure')) {
    const w = weightFor('Blood Pressure');
    if (sodium > 1.2) {
      applyFactor('High sodium — a concern with blood pressure', Math.round(20 * w), 'condition', 'negative');
    } else if (sodium > 0.3) {
      applyFactor('Moderate sodium — monitor with blood pressure', Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('Low sodium — blood-pressure-friendly', 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('High Cholesterol')) {
    const w = weightFor('High Cholesterol');
    if (satFat > 5) {
      applyFactor('Very high saturated fat — a concern with high cholesterol', Math.round(20 * w), 'condition', 'negative');
    } else if (satFat > 1.5) {
      applyFactor('Moderate saturated fat — monitor with high cholesterol', Math.round(8 * w), 'condition', 'negative');
    } else {
      applyFactor('Low saturated fat — heart-friendly', 6, 'condition', 'positive');
    }
  }
  if (conditions.includes('Heart Disease')) {
    const w = weightFor('Heart Disease');
    const transFat = num(features['trans-fat_100g']);
    if (transFat > 0) {
      applyFactor('Contains trans fat — best avoided with heart disease', Math.round(25 * w), 'condition', 'negative');
    }
    if (sodium > 0.3) {
      applyFactor('Sodium may be too high for a heart-healthy diet', Math.round(12 * w), 'condition', 'negative');
    }
    if (satFat > 1.5) {
      applyFactor('Saturated fat may be too high for a heart-healthy diet', Math.round(10 * w), 'condition', 'negative');
    }
  }
  if (conditions.includes('Kidney Disease')) {
    const w = weightFor('Kidney Disease');
    if (sodium > 0.3) {
      applyFactor('Sodium may be too high for kidney disease', Math.round(15 * w), 'condition', 'negative');
    }
    const phosphateHit = textIncludesAny(ingredientsText, PHOSPHATE_ADDITIVE_KEYWORDS);
    if (phosphateHit.length) {
      applyFactor('Contains phosphate additives — a common concern with kidney disease', Math.round(15 * w), 'condition', 'negative');
    }
    // Later CKD stages typically call for LOWER protein intake, the
    // opposite of a muscle-gain goal — flag the conflict rather than
    // silently rewarding high protein as the goal-alignment rule below would.
    if (details['Kidney Disease']?.severity === 'severe' && protein > 15) {
      applyFactor('High protein — may need to be limited at this kidney disease stage', 10, 'condition', 'negative');
    }
  }
  if (conditions.includes('Thyroid')) {
    const thyroidType = details.Thyroid?.type;
    if (thyroidType === 'Hypothyroidism' && textIncludesAny(ingredientsText, ['soy', 'soya']).length > 0) {
      applyFactor('Contains soy — some hypothyroidism guidance suggests limiting soy', 10, 'condition', 'negative');
    }
  }
  if (conditions.includes('IBS')) {
    const w = weightFor('IBS');
    const fodmapHits = textIncludesAny(ingredientsText, FODMAP_KEYWORDS);
    if (fodmapHits.length) {
      applyFactor(`Contains ${fodmapHits[0]} — a common high-FODMAP trigger for IBS`, Math.round(12 * w), 'condition', 'negative');
    }
  }

  // Obesity is auto-derived from BMI (already collected via
  // age/height/weight) rather than asked as a separate condition —
  // it's more accurate than self-report and avoids a redundant question.
  if (profile.bmiSeverity) {
    const w = SEVERITY_WEIGHT[profile.bmiSeverity] ?? 1.0;
    if (energy > 400) {
      applyFactor('High calorie density for your current weight-management profile', Math.round(12 * w), 'condition', 'negative');
    }
  }

  // ---- 4. Pregnancy / breastfeeding safety (CDC/FDA guidance) ----
  if (profile.lifeStage === 'pregnant' || profile.lifeStage === 'breastfeeding') {
    const label = profile.lifeStage === 'pregnant' ? 'pregnancy' : 'breastfeeding';
    const unsafeHit = textIncludesAny(ingredientsText, PREGNANCY_UNSAFE_KEYWORDS);
    const deliHit = textIncludesAny(ingredientsText, PREGNANCY_DELI_KEYWORDS);
    const mercuryHit = textIncludesAny(ingredientsText, PREGNANCY_HIGH_MERCURY_FISH);
    const alcoholHit = textIncludesAny(ingredientsText, PREGNANCY_ALCOHOL_KEYWORDS);
    if (unsafeHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 10);
      score = Math.min(score, 10);
      const text = `Unpasteurized — not recommended during ${label} (listeria risk)`;
      negatives.push(text);
      factors.push({ text, points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (mercuryHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 15);
      score = Math.min(score, 15);
      const text = `Contains ${mercuryHit[0]} — high-mercury fish best avoided during ${label}`;
      negatives.push(text);
      factors.push({ text, points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (alcoholHit.length) {
      unsafe = true;
      const capPoints = score - Math.min(score, 10);
      score = Math.min(score, 10);
      const text = `Contains alcohol — not recommended during ${label}`;
      negatives.push(text);
      factors.push({ text, points: -Math.round(capPoints), category: 'lifestage', sentiment: 'negative' });
    }
    if (deliHit.length) {
      applyFactor(`Contains processed/deli meat — heat thoroughly or avoid during ${label} (listeria risk)`, 20, 'lifestage', 'negative');
    }
  }

  // ---- 5. Health goal alignment ----
  const goal = profile.fitnessGoal || 'General Health';
  if (goal === 'Weight Loss') {
    if (energy > 400) {
      applyFactor('High calorie density works against a weight-loss goal', 15, 'goal', 'negative');
    }
    if (sugars > 22.5) {
      applyFactor('High sugar works against a weight-loss goal', 10, 'goal', 'negative');
    }
    if (fiber >= 3) {
      applyFactor('Good fiber — supports satiety for weight loss', 8, 'goal', 'positive');
    }
    if (protein >= 10) {
      applyFactor('Decent protein — supports weight-loss goals', 5, 'goal', 'positive');
    }
  } else if (goal === 'Muscle Gain') {
    if (protein >= 15) {
      applyFactor('High protein — supports muscle-gain goals', 15, 'goal', 'positive');
    } else if (protein < 5) {
      applyFactor('Low protein for a muscle-gain goal', 10, 'goal', 'negative');
    }
  } else if (goal === 'Maintain Weight') {
    if (energy <= 400 && sugars <= 22.5 && fat <= 17.5) {
      applyFactor('Balanced macros — fits a weight-maintenance goal', 8, 'goal', 'positive');
    }
  } else {
    // General Health
    if (fiber >= 3) {
      applyFactor('Good source of fiber', 5, 'goal', 'positive');
    }
    if (sugars > 22.5) {
      applyFactor('High sugar for general health', 8, 'goal', 'negative');
    }
    if (satFat > 5) {
      applyFactor('High saturated fat for general health', 8, 'goal', 'negative');
    }
  }

  // ---- 6. Age-based adjustments ----
  // AHA 2016: children/teens should keep added sugar well under general
  // adult guidance — weight the sugar penalty more heavily for minors.
  const age = typeof profile.age === 'number' ? profile.age : null;
  if (age != null && age < CHILD_AGE_CUTOFF && sugars > 15) {
    applyFactor('High sugar — extra caution recommended for children', 10, 'age', 'negative');
  }
  // Older adults are more salt-sensitive on average (AHA); weight
  // sodium slightly more heavily even without a diagnosed condition.
  if (age != null && age >= SENIOR_AGE_CUTOFF && sodium > 0.6) {
    applyFactor('Sodium may be worth watching more closely at your age', 8, 'age', 'negative');
  }

  // ---- 7. Diet preference conflicts ----
  const diet = profile.dietaryPreference;
  if (diet === 'Vegan') {
    const hits = textIncludesAny(ingredientsText, VEGAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — conflicts with your Vegan preference`, 25, 'diet', 'negative');
    } else {
      applyFactor('No animal-derived ingredients detected — matches your Vegan preference', 4, 'diet', 'positive');
    }
  } else if (diet === 'Vegetarian' || diet === 'Eggetarian') {
    const hits = textIncludesAny(ingredientsText, VEGETARIAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — conflicts with your ${diet} preference`, 25, 'diet', 'negative');
    } else {
      applyFactor(`No meat/fish ingredients detected — matches your ${diet} preference`, 4, 'diet', 'positive');
    }
  } else if (diet === 'Jain') {
    const meatHits = textIncludesAny(ingredientsText, VEGETARIAN_CONFLICT_KEYWORDS);
    const rootHits = textIncludesAny(ingredientsText, JAIN_EXTRA_CONFLICT_KEYWORDS);
    if (meatHits.length) {
      applyFactor(`Contains ${meatHits[0]} — conflicts with your Jain preference`, 25, 'diet', 'negative');
    }
    if (rootHits.length) {
      applyFactor(`Contains ${rootHits[0]} — typically avoided in Jain diets`, 15, 'diet', 'negative');
    }
    if (!meatHits.length && !rootHits.length) {
      applyFactor('No meat or root-vegetable ingredients detected — matches your Jain preference', 4, 'diet', 'positive');
    }
  } else if (diet === 'Pescatarian') {
    const hits = textIncludesAny(ingredientsText, PESCATARIAN_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — conflicts with your Pescatarian preference`, 25, 'diet', 'negative');
    } else {
      applyFactor('No non-fish meat detected — matches your Pescatarian preference', 4, 'diet', 'positive');
    }
  } else if (diet === 'Halal') {
    const hits = textIncludesAny(ingredientsText, HALAL_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — conflicts with your Halal preference`, 25, 'diet', 'negative');
    } else {
      applyFactor('No pork or alcohol ingredients detected — matches your Halal preference', 4, 'diet', 'positive');
    }
  } else if (diet === 'Kosher') {
    const hits = textIncludesAny(ingredientsText, KOSHER_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — conflicts with your Kosher preference`, 25, 'diet', 'negative');
    } else {
      applyFactor('No pork or shellfish ingredients detected — matches your Kosher preference', 4, 'diet', 'positive');
    }
  } else if (diet === 'Keto') {
    const netCarbs = num(features.carbohydrates_100g) - fiber;
    if (netCarbs > 10) {
      applyFactor('High net carbs — not ideal for a Keto diet', 15, 'diet', 'negative');
    } else {
      applyFactor('Low net carbs — fits a Keto diet', 8, 'diet', 'positive');
    }
  } else if (diet === 'Paleo') {
    const hits = textIncludesAny(ingredientsText, PALEO_CONFLICT_KEYWORDS);
    if (hits.length) {
      applyFactor(`Contains ${hits[0]} — not typically part of a Paleo diet`, 15, 'diet', 'negative');
    } else {
      applyFactor('No grain/legume/dairy ingredients detected — matches your Paleo preference', 4, 'diet', 'positive');
    }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));

  let level = 'Fair Match';
  if (unsafe) level = 'Not Safe For You';
  else if (score >= 85) level = 'Excellent Match';
  else if (score >= 65) level = 'Good Match';
  else if (score >= 45) level = 'Fair Match';
  else if (score >= 25) level = 'Poor Match';
  else level = 'Not Recommended';

  // Sort factors by absolute point impact (largest first) so the
  // "Why This Differs For You" list leads with what actually moved
  // the score the most, matching how a clinician would prioritize.
  factors.sort((a, b) => Math.abs(b.points) - Math.abs(a.points));

  return { score, level, unsafe, positives, negatives, factors };
}

/**
 * Runs a real, branded alternative product (from Open Food Facts, via
 * findAlternatives()) through the SAME personalization engine used
 * for the user's own scanned product — this is a thin reshaping
 * adapter, not a second matching implementation. The whole point is
 * that "is this product a personalized fit" is answered by exactly
 * one function (computePersonalizedMatch), whether the product came
 * from a photo the user took or from Open Food Facts' database.
 *
 * @param {object} profile - result of getProfile()
 * @param {object} alternative - one entry from findAlternatives()'s alternatives array
 * @returns {object} the alternative, with a `personalizedMatch` field attached
 */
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
 * (not just a minor point deduction) — used to filter alternatives
 * that violate the user's stated diet (e.g. suggesting a product with
 * meat to a Vegan). Diet conflicts in computePersonalizedMatch are
 * coded as a single factor of at least 15 points in the 'diet'
 * category; smaller diet-related notes (like a Keto net-carb penalty)
 * don't reach this threshold and aren't treated as a hard conflict.
 */
export function hasDietConflict(personalizedMatch) {
  return (personalizedMatch?.factors || []).some(
    (f) => f.category === 'diet' && f.sentiment === 'negative' && Math.abs(f.points) >= 15
  );
}
