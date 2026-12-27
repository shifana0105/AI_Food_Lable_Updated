/**
 * Logic tests for the frontend nutrition / personalization helpers.
 *
 * The Expo screens cannot run directly in plain Node because they import
 * React Native. This runner copies the pure helper modules to a temp
 * directory as .mjs files, stubs the i18n translator, and checks the
 * calculation / wording logic that drives the Result screen.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(here, '..', 'src', 'utils');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nutriscan-logic-'));
let passed = 0;

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS ${name}`);
  } catch (err) {
    console.error(`FAIL ${name}`);
    console.error(err.message);
    process.exitCode = 1;
  }
}

try {
  fs.copyFileSync(path.join(src, 'nutritionBasis.js'), path.join(tmp, 'nutritionBasis.mjs'));
  fs.copyFileSync(path.join(src, 'dailyValues.js'), path.join(tmp, 'dailyValues.mjs'));
  fs.copyFileSync(path.join(src, 'allergenMatch.js'), path.join(tmp, 'allergenMatch.mjs'));
  fs.copyFileSync(path.join(src, 'clinicalThresholds.js'), path.join(tmp, 'clinicalThresholds.mjs'));

  let personalization = fs.readFileSync(path.join(src, 'personalization.js'), 'utf8');
  personalization = personalization
    .replace("from './clinicalThresholds'", "from './clinicalThresholds.mjs'")
    .replace("from './allergenMatch'", "from './allergenMatch.mjs'")
    .replace("from '../i18n'", "from './i18n.mjs'");
  fs.writeFileSync(path.join(tmp, 'personalization.mjs'), personalization);
  fs.writeFileSync(
    path.join(tmp, 'i18n.mjs'),
    "export function translate(lang, key, vars) { return key + (vars ? ' ' + JSON.stringify(vars) : ''); }\n"
  );

  const basisMod = await import(pathToFileURL(path.join(tmp, 'nutritionBasis.mjs')).href);
  const dvMod = await import(pathToFileURL(path.join(tmp, 'dailyValues.mjs')).href);
  const allergenMod = await import(pathToFileURL(path.join(tmp, 'allergenMatch.mjs')).href);
  const persMod = await import(pathToFileURL(path.join(tmp, 'personalization.mjs')).href);

  // ---------------- nutritionBasis ----------------
  check('formatNutritionValue keeps < operator', () => {
    assert.equal(basisMod.formatNutritionValue(1, 'g', '<'), '<1 g');
    assert.equal(basisMod.formatNutritionValue(5, 'mg', '>'), '>5 mg');
    assert.equal(basisMod.formatNutritionValue(10, 'g', null), '10 g');
  });

  const laysParsed = {
    serving: { size: 28, unit: 'g', type: 'per_serving' },
    nutrition_basis: {
      declared: 'per_serving',
      serving_size: 28,
      serving_unit: 'g',
      per100_basis: 'per_100g',
      converted: true,
      conversion_factor: 100 / 28,
    },
  };

  check('resolveNutritionBasis uses backend metadata (Lay\'s)', () => {
    const b = basisMod.resolveNutritionBasis(laysParsed);
    assert.equal(b.declared, 'per_serving');
    assert.equal(b.per100, 'per_100g');
    assert.equal(b.converted, true);
    assert.ok(Math.abs(b.factor - 100 / 28) < 1e-6);
  });

  check('resolveNutritionBasis legacy fallback / missing size', () => {
    const per100 = basisMod.resolveNutritionBasis({ serving: { size: 100, unit: 'g', type: 'per_100g' } });
    assert.equal(per100.per100, 'per_100g');
    assert.equal(per100.converted, false);
    const missing = basisMod.resolveNutritionBasis({ serving: { size: null, unit: null, type: 'per_serving' } });
    assert.equal(missing.per100, null);
    assert.equal(missing.factor, null);
  });

  check('perServingToPer100 conversion (no double conversion)', () => {
    const serving = { size: 28, unit: 'g', type: 'per_serving' };
    assert.ok(Math.abs(basisMod.perServingToPer100(160, serving) - 571.4286) < 0.01);
    assert.ok(Math.abs(basisMod.perServingToPer100(1, serving, 100 / 28) - 3.5714) < 0.01);
    // Already per-100g: never scaled again.
    assert.equal(basisMod.perServingToPer100(500, { size: 100, unit: 'g', type: 'per_100g' }), null);
    // Missing size: no invented conversion.
    assert.equal(basisMod.perServingToPer100(160, { size: null, unit: null, type: 'per_serving' }), null);
  });

  // ---------------- dailyValues ----------------
  check('percentDV FDA/EU/FSSAI and missing values', () => {
    assert.equal(dvMod.percentDV(170, 'sodium', 'FDA'), 7); // 170/2300
    assert.equal(dvMod.percentDV(1.5, 'saturatedFat', 'FDA'), 8); // 1.5/20
    assert.equal(dvMod.percentDV(10, 'totalSugars', 'EU'), 11); // 10/90
    assert.equal(dvMod.percentDV(null, 'sodium', 'FDA'), null);
    assert.equal(dvMod.percentDV(undefined, 'addedSugar', 'FDA'), null);
    // No FDA reference for total sugars -> no 0% DV invented.
    assert.equal(dvMod.percentDV(5, 'totalSugars', 'FDA'), null);
    // FSSAI adult references from the 2020 labelling regulations.
    assert.equal(dvMod.percentDV(10, 'addedSugar', 'FSSAI'), 20); // 10/50
    assert.equal(dvMod.percentDV(400, 'sodium', 'FSSAI'), 20); // 400/2000
    assert.equal(dvMod.percentDV(22, 'saturatedFat', 'FSSAI'), 100); // 22/22
    // ICMR-NIN RDA for protein varies, so no fixed %RDA is invented.
    assert.equal(dvMod.percentDV(10, 'protein', 'FSSAI'), null);
    // Unknown standard never silently falls back to FDA.
    assert.equal(dvMod.percentDV(170, 'sodium', null), null);
    assert.equal(dvMod.percentDV(170, 'sodium', 'UNKNOWN'), null);
  });

  check('resolveDailyValueStandard reads label markers only', () => {
    assert.equal(dvMod.resolveDailyValueStandard('% Daily Value*'), 'FDA');
    assert.equal(dvMod.resolveDailyValueStandard('Reference intake of an average adult'), 'EU');
    assert.equal(
      dvMod.resolveDailyValueStandard('FSSAI Lic. No. 100123456789\nNutritional Information\n% RDA'),
      'FSSAI'
    );
    assert.equal(dvMod.resolveDailyValueStandard('Energy 100 kcal Protein 2 g'), null);
  });

  // ---------------- Allergen status ----------------
  check('allergen screen: no match is cautious, not a guarantee', () => {
    const parsed = {
      ingredients: ['Potatoes', 'vegetable oil', 'and salt'],
      allergens: [],
      allergen_info: {
        declared: [], from_ingredients: [], may_contain: [], detected: [],
        status: 'no_match_detected', ingredient_list_found: true, advisory_found: false,
      },
    };
    const status = allergenMod.buildAllergenStatus(['Gluten'], parsed);
    assert.equal(status.conflict, false);
    assert.equal(status.titleKey, 'result_signalNoMatch');
    assert.equal(status.bodyKey, 'result_signalNoMatchBody');
    assert.match(status.bodyKey, /NoMatchBody/);
  });

  check('allergen screen: may-contain is distinct and warned', () => {
    const parsed = {
      ingredients: ['Potatoes', 'Salt'],
      allergens: ['peanuts'],
      allergen_info: {
        declared: [], from_ingredients: [], may_contain: ['peanuts'], detected: ['peanuts'],
        status: 'may_contain', ingredient_list_found: true, advisory_found: true,
      },
    };
    const status = allergenMod.buildAllergenStatus(['Peanuts'], parsed);
    assert.equal(status.conflict, true);
    assert.equal(status.tone, 'danger');
    assert.equal(status.titleKey, 'result_signalCrossContact');
  });

  check('allergen screen: ingested match wins', () => {
    const parsed = {
      ingredients: ['Wheat Flour', 'Sugar'],
      allergens: ['gluten'],
      allergen_info: {
        declared: ['gluten'], from_ingredients: ['gluten'], may_contain: [], detected: ['gluten'],
        status: 'contains', ingredient_list_found: true, advisory_found: false,
      },
    };
    const status = allergenMod.buildAllergenStatus(['Gluten'], parsed);
    assert.equal(status.conflict, true);
    assert.equal(status.titleKey, 'result_signalConflict');
  });

  check('allergen screen: insufficient information', () => {
    const parsed = { ingredients: [], allergens: [], allergen_info: { status: 'insufficient', ingredient_list_found: false } };
    const status = allergenMod.buildAllergenStatus(['Gluten'], parsed);
    assert.equal(status.conflict, false);
    assert.equal(status.titleKey, 'result_signalInsufficient');
  });

  // ---------------- Personalization ----------------
  const laysResult = {
    parsed_label: {
      ...laysParsed,
      ingredients: ['Potatoes', 'vegetable oil (sunflower, corn and/or canola oil)', 'and salt'],
      allergens: [],
      allergen_info: {
        declared: [], from_ingredients: [], may_contain: [], detected: [],
        status: 'no_match_detected', ingredient_list_found: true, advisory_found: false,
      },
    },
    ml_features: {
      energy_100g: 571.43,
      fat_100g: 35.71,
      'saturated-fat_100g': 5.36,
      'trans-fat_100g': 0,
      carbohydrates_100g: 53.57,
      sugars_100g: 3.57,
      fiber_100g: 3.57,
      proteins_100g: 7.14,
      sodium_100g: 0.61,
      added_sugars_100g: null,
    },
  };

  const laysProfile = {
    age: 21,
    gender: 'Male',
    height: 186,
    weight: 70,
    bmi: 20.2,
    bmiCategory: 'normal',
    bmiSeverity: null,
    fitnessGoal: 'Weight Loss',
    dietaryPreference: 'Keto',
    allergies: ['Gluten'],
    diseases: [],
    conditionDetails: {},
    lifeStage: 'none',
  };

  check('Lay\'s additive score is 78, then capped to 49 by the major Keto conflict', () => {
    const match = persMod.computePersonalizedMatch(laysProfile, laysResult);
    const byKey = Object.fromEntries(match.factors.map((f) => [f.key, f.points]));
    assert.equal(byKey.r_diet_keto_high, -15);
    assert.equal(byKey.r_goal_high_calorie_wl, -15);
    assert.equal(byKey.r_goal_fiber_wl, 8);
    assert.equal(match.factors.some((f) => f.category === 'allergy'), false);
    // The factor weights themselves are unchanged: 100 -15 -15 +8 = 78.
    const sum = match.factors.reduce((acc, f) => acc + f.points, 0);
    assert.equal(100 + sum, 78);
    // A major diet conflict cannot be hidden by nutrient/goal bonuses.
    assert.equal(match.scoreCap, 49);
    assert.equal(match.capReason, 'r_diet_keto_high');
    assert.equal(match.score, 49);
    assert.equal(match.level, 'Fair Match');
    assert.equal(match.dimensions.diet.status, 'conflict');
    assert.equal(match.dimensions.healthGoal.status, 'conflict');
    assert.equal(match.dimensions.allergens.status, 'no_match_detected');
  });

  check('Cheerios Keto conflict is not hidden by Weight-Loss fiber/protein bonuses', () => {
    const cheeriosResult = {
      ...laysResult,
      analysis: { general_score: 77, nutrition_grade: 'B' },
      ml_features: {
        energy_100g: 357.14,
        fat_100g: 2,
        'saturated-fat_100g': 0.5,
        carbohydrates_100g: 20,
        sugars_100g: 1,
        fiber_100g: 3,
        proteins_100g: 10.71,
        sodium_100g: 0.5,
      },
    };
    const match = persMod.computePersonalizedMatch(laysProfile, cheeriosResult);
    const byKey = Object.fromEntries(match.factors.map((f) => [f.key, f.points]));
    assert.equal(byKey.r_diet_keto_high, -15);
    assert.equal(byKey.r_goal_fiber_wl, 8);
    assert.equal(byKey.r_goal_protein_wl, 5);
    assert.equal(100 - 15 + 8 + 5, 98);
    assert.equal(match.scoreCap, 49);
    assert.equal(match.score, 49);
    assert.equal(match.level, 'Fair Match');
    assert.notEqual(match.level, 'Excellent Match');
    // General quality stays a separate dimension from personal suitability.
    assert.equal(match.dimensions.generalQuality.score, 77);
    assert.equal(match.dimensions.diet.status, 'conflict');
    assert.equal(match.dimensions.healthGoal.status, 'aligned');
  });

  check('Keto net carbs = carbs - fibre (per 100 g); threshold 10 g', () => {
    const profile = { ...laysProfile, fitnessGoal: 'General Health' };
    const high = persMod.computePersonalizedMatch(profile, {
      parsed_label: { ingredients: [], allergens: [] },
      ml_features: { carbohydrates_100g: 14, fiber_100g: 1 },
    });
    assert.equal(high.factors.find((f) => f.key === 'r_diet_keto_high')?.points, -15);

    const low = persMod.computePersonalizedMatch(profile, {
      parsed_label: { ingredients: [], allergens: [] },
      ml_features: { carbohydrates_100g: 5, fiber_100g: 1 },
    });
    assert.equal(low.factors.find((f) => f.key === 'r_diet_keto_ok')?.points, 8);
  });

  check('Missing nutrients are not treated as zero (no false bonuses)', () => {
    const profile = {
      ...laysProfile,
      dietaryPreference: 'Keto',
      fitnessGoal: 'Weight Loss',
      diseases: ['Diabetes', 'Blood Pressure', 'High Cholesterol'],
      conditionDetails: {
        Diabetes: { severity: 'moderate' },
        'Blood Pressure': { severity: 'moderate' },
        'High Cholesterol': { severity: 'moderate' },
      },
    };
    const match = persMod.computePersonalizedMatch(profile, {
      parsed_label: { ingredients: [], allergens: [] },
      ml_features: {
        energy_100g: null,
        'saturated-fat_100g': null,
        sugars_100g: null,
        fiber_100g: null,
        proteins_100g: null,
        sodium_100g: null,
        carbohydrates_100g: null,
      },
    });
    const keys = match.factors.map((f) => f.key);
    assert.equal(keys.includes('r_diabetes_low_sugar'), false);
    assert.equal(keys.includes('r_bp_low_sodium'), false);
    assert.equal(keys.includes('r_chol_low_satfat'), false);
    assert.equal(keys.includes('r_diet_keto_ok'), false);
    assert.equal(keys.includes('r_diet_keto_high'), false);
    assert.equal(keys.includes('r_goal_fiber_wl'), false);
    // No nutrient data at all -> no invented 100/100 score.
    assert.equal(match.score, null);
    assert.equal(match.level, 'Unavailable');
  });

  check('Keto with carbs known, fibre unknown: no confirmed Keto bonus', () => {
    const match = persMod.computePersonalizedMatch(
      { ...laysProfile, fitnessGoal: 'General Health' },
      {
        parsed_label: { ingredients: [], allergens: [] },
        ml_features: { carbohydrates_100g: 4, fiber_100g: null },
      }
    );
    const keys = match.factors.map((f) => f.key);
    assert.equal(keys.includes('r_diet_keto_ok'), false);
    assert.equal(keys.includes('r_diet_keto_high'), false);
  });

  check('Personal allergy match uses may-contain wording and stays unsafe', () => {
    const match = persMod.computePersonalizedMatch(
      { ...laysProfile, dietaryPreference: null, allergies: ['Peanuts'] },
      {
        parsed_label: {
          ingredients: ['Potatoes', 'Salt'],
          allergens: ['peanuts'],
          allergen_info: {
            declared: [], from_ingredients: [], may_contain: ['peanuts'], detected: ['peanuts'],
            status: 'may_contain',
          },
        },
        ml_features: { energy_100g: 500, protein_100g: 5 },
      }
    );
    assert.equal(match.unsafe, true);
    assert.ok(match.factors.some((f) => f.key === 'r_allergy_mayContain'));
    assert.equal(match.factors.some((f) => f.key === 'r_allergy_contains'), false);
  });

  check('Vegan conflict is not hidden by nutrient bonuses and is capped', () => {
    const match = persMod.computePersonalizedMatch(
      { ...laysProfile, dietaryPreference: 'Vegan', allergies: [], fitnessGoal: 'General Health' },
      {
        parsed_label: { ingredients: ['Milk', 'Sugar'], allergens: [] },
        ml_features: { energy_100g: 300, fiber_100g: 10, proteins_100g: 15, carbohydrates_100g: 50 },
      }
    );
    const f = match.factors.find((x) => x.key === 'r_diet_vegan_conflict');
    assert.equal(f?.points, -25);
    assert.equal(match.capReason, 'r_diet_vegan_conflict');
    assert.equal(match.score, 49);
    assert.equal(match.level, 'Fair Match');
    assert.equal(match.dimensions.diet.status, 'conflict');
  });

  check('Halal conflict is capped independently of nutrient bonuses', () => {
    const match = persMod.computePersonalizedMatch(
      { ...laysProfile, dietaryPreference: 'Halal', allergies: [], fitnessGoal: 'General Health' },
      {
        parsed_label: { ingredients: ['Pork', 'Water', 'Salt'], allergens: [] },
        ml_features: { energy_100g: 250, fiber_100g: 9, proteins_100g: 18, carbohydrates_100g: 20 },
      }
    );
    assert.equal(match.factors.find((x) => x.key === 'r_diet_halal_conflict')?.points, -25);
    assert.equal(match.capReason, 'r_diet_halal_conflict');
    assert.equal(match.score, 49);
    assert.equal(match.level, 'Fair Match');
  });

  console.log(`\n${passed} frontend logic checks passed.`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
