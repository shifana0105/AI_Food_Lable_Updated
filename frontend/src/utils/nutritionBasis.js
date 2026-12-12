/**
 * Serving-basis helpers for the nutrition panel.
 *
 * The OCR service reports two different things on purpose:
 *  - parsed_label.nutrition: the amount exactly as printed on the label,
 *    usually "per serving" (e.g. Lay's: 170 mg sodium for 28 g).
 *  - ml_features: per-100 g values, already converted once by the
 *    backend (unit_converter.py) and used by scoring.
 *
 * These helpers never convert a value a second time. They only convert
 * the per-serving number for display, and only when both the serving
 * size in grams and a numeric value exist.
 */

const GRAM_UNITS = ['g', 'gram', 'grams', 'gm', 'gms'];

export function servingSizeInGrams(serving) {
  const size = serving?.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return null;

  const unit = String(serving?.unit || 'g').toLowerCase().trim();
  if (GRAM_UNITS.includes(unit)) return size;
  if (unit === 'mg') return size / 1000;
  if (unit === 'kg') return size * 1000;
  // ml / oz / unknown: not a reliable mass, so no per-100 g claim is made.
  return null;
}

/**
 * True when the label itself is already stated per 100 g / 100 ml, so
 * the printed values ARE the per-100 g values and must not be scaled.
 */
export function isAlreadyPer100(serving) {
  const type = String(serving?.type || '').toLowerCase();
  return type === 'per_100g' || type === 'per_100ml' || type === 'per100g';
}

/**
 * Convert one per-serving amount to per 100 g. Returns null when the
 * conversion is not reliable (no serving size, bad value, 100 g label).
 */
export function perServingToPer100(value, serving) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (isAlreadyPer100(serving)) return null;
  const grams = servingSizeInGrams(serving);
  if (!grams) return null;
  return (value * 100) / grams;
}

/** Round to a readable number: 2 decimals for small values, else 1. */
export function roundNutrition(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const abs = Math.abs(value);
  if (abs >= 100) return Math.round(value);
  if (abs >= 10) return Math.round(value * 10) / 10;
  return Math.round(value * 100) / 100;
}

/**
 * "less than 1 g" -> "<1 g", "greater than 5 g" -> ">5 g",
 * approximate -> "~1.2 g". Exact values keep no marker.
 */
export function formatNutritionValue(value, unit, comparison) {
  if (value == null || value === '') return '-';
  const rounded = typeof value === 'number' ? roundNutrition(value) : value;
  const marker = comparison === '<' ? '<' : comparison === '>' ? '>' : comparison === '~' ? '~' : '';
  return `${marker}${rounded}${unit ? ` ${unit}` : ''}`;
}
