/**
 * Maps the fixed English strings the OCR/analysis service returns
 * (config/nutrition_rules.json — nutrient band labels and threshold
 * warnings) to interface translation keys, so the Result screen can
 * show them in the selected language instead of English.
 *
 * The numbers stay exactly as the service computed them; only the
 * words around them are translated. Unknown strings fall back to the
 * original text, so a new backend label never disappears.
 */

// Nutrient band labels (analysis.positive_reasons / negative_reasons).
export const NUTRIENT_LABEL_KEYS = {
  'Low Energy Density': 'nl_low_energy',
  'Moderate Energy Density': 'nl_moderate_energy',
  'High Energy Density': 'nl_high_energy',
  'Very High Energy Density': 'nl_very_high_energy',
  'Low Sugar': 'nl_low_sugar',
  'Moderate Sugar': 'nl_moderate_sugar',
  'High Sugar': 'nl_high_sugar',
  'Very High Sugar': 'nl_very_high_sugar',
  'Low Added Sugar': 'nl_low_added_sugar',
  'Moderate Added Sugar': 'nl_moderate_added_sugar',
  'High Added Sugar': 'nl_high_added_sugar',
  'Very High Added Sugar': 'nl_very_high_added_sugar',
  'Low Protein': 'nl_low_protein',
  'Source of Protein': 'nl_source_protein',
  'High Protein': 'nl_high_protein',
  'Low Fiber': 'nl_low_fiber',
  'Source of Fiber': 'nl_source_fiber',
  'Good Fiber': 'nl_good_fiber',
  'Low Fat': 'nl_low_fat',
  'Moderate Fat': 'nl_moderate_fat',
  'High Fat': 'nl_high_fat',
  'Very High Fat': 'nl_very_high_fat',
  'Low Saturated Fat': 'nl_low_satfat',
  'Moderate Saturated Fat': 'nl_moderate_satfat',
  'High Saturated Fat': 'nl_high_satfat',
  'Very High Saturated Fat': 'nl_very_high_satfat',
  'No Trans Fat': 'nl_no_transfat',
  'Contains Trans Fat': 'nl_contains_transfat',
  'High Trans Fat': 'nl_high_transfat',
  'Low Sodium': 'nl_low_sodium',
  'Moderate Sodium': 'nl_moderate_sodium',
  'High Sodium': 'nl_high_sodium',
  'Very High Sodium': 'nl_very_high_sodium',
};

// Threshold warnings. Each returns a key plus the numeric value and
// unit the service already computed, so no precision is invented.
const WARNING_DEFS = [
  { test: /^High Energy Density \(above 400 kcal per 100 g\)$/, key: 'warn_energy', vars: { value: 400 } },
  { test: /^High Sugar \(above 22\.5 g per 100 g\)$/, key: 'warn_sugar', vars: { value: 22.5 } },
  { test: /^High Added Sugar \(above 10 g per 100 g\)$/, key: 'warn_added_sugar', vars: { value: 10 } },
  { test: /^High Total Fat \(above 17\.5 g per 100 g\)$/, key: 'warn_fat', vars: { value: 17.5 } },
  { test: /^High Saturated Fat \(above 5 g per 100 g\)$/, key: 'warn_satfat', vars: { value: 5 } },
  { test: /^Contains Trans Fat \(above 0\.1 g per 100 g\)$/, key: 'warn_transfat', vars: { value: 0.1 } },
  { test: /^High Sodium \(above 0\.6 g per 100 g\)$/, key: 'warn_sodium', vars: { value: 0.6 } },
];

/** Returns { key, vars } for a backend warning, or null. */
export function warningToMessage(text) {
  const raw = String(text || '');
  for (const def of WARNING_DEFS) {
    if (def.test.test(raw)) return { key: def.key, vars: def.vars };
  }
  return null;
}

/** Returns a translation key for a nutrient band label, or null. */
export function nutrientLabelKey(text) {
  return NUTRIENT_LABEL_KEYS[String(text || '').trim()] || null;
}
