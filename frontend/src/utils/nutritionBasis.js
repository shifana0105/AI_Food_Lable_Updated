/**
 * Serving-basis helpers for the nutrition panel.
 *
 * The OCR service reports two different things on purpose:
 *  - parsed_label.nutrition: the amount exactly as printed on the label
 *    in the label's declared basis (e.g. Lay's: 170 mg sodium for 28 g).
 *  - ml_features: per-100 g / per-100 ml values, already converted once
 *    by the backend. A None value means "not detected / not convertible".
 *  - parsed_label.nutrition_basis: which basis the label declared and
 *    whether a reliable per-100 conversion exists.
 *
 * These helpers never convert a value a second time. They only convert
 * the printed per-serving number for display when the backend basis
 * says a reliable conversion exists.
 */

const GRAM_UNITS = ['g', 'gram', 'grams', 'gm', 'gms'];
const VOLUME_UNITS = ['ml', 'milliliter', 'milliliters', 'millilitre', 'millilitres'];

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

export function servingSizeInMl(serving) {
  const size = serving?.size;
  if (typeof size !== 'number' || !Number.isFinite(size) || size <= 0) return null;

  const unit = String(serving?.unit || '').toLowerCase().trim();
  if (VOLUME_UNITS.includes(unit)) return size;
  if (unit === 'l' || unit === 'liter' || unit === 'litre' || unit === 'liters' || unit === 'litres') {
    return size * 1000;
  }
  return null;
}

/**
 * True when the label itself is already stated per 100 g / 100 ml, so
 * the printed values ARE the per-100 g values and must not be scaled.
 */
export function isAlreadyPer100(serving) {
  const type = String(serving?.type || '').toLowerCase();
  return type === 'per_100g' || type === 'per_100ml';
}

/**
 * Resolve the declared basis and the per-100 conversion target from the
 * backend metadata, with a safe fallback for older saved results.
 *
 * Returns:
 *   {
 *     declared: 'per_serving' | 'per_container' | 'per_100g' | 'per_100ml',
 *     per100: 'per_100g' | 'per_100ml' | null,
 *     servingSize, servingUnit,
 *     converted: boolean,
 *     factor: number | null,   // multiply printed value to get per-100
 *   }
 */
export function resolveNutritionBasis(parsed) {
  const serving = parsed?.serving || {};
  const info = parsed?.nutrition_basis;

  if (info && typeof info === 'object') {
    const declared = String(info.declared || serving.type || 'per_serving').toLowerCase();
    const per100 = info.per100_basis || null;
    return {
      declared,
      per100,
      servingSize: info.serving_size ?? serving.size ?? null,
      servingUnit: info.serving_unit ?? serving.unit ?? null,
      converted: !!info.converted,
      factor: typeof info.conversion_factor === 'number' ? info.conversion_factor : null,
    };
  }

  // Legacy fallback (results created before nutrition_basis existed).
  const declared = String(serving.type || 'per_serving').toLowerCase();
  if (isAlreadyPer100(serving)) {
    return {
      declared,
      per100: declared,
      servingSize: serving.size ?? null,
      servingUnit: serving.unit ?? null,
      converted: false,
      factor: 1,
    };
  }
  const grams = servingSizeInGrams(serving);
  const ml = servingSizeInMl(serving);
  if (grams != null) {
    return {
      declared,
      per100: 'per_100g',
      servingSize: serving.size,
      servingUnit: serving.unit,
      converted: true,
      factor: 100 / grams,
    };
  }
  if (ml != null) {
    return {
      declared,
      per100: 'per_100ml',
      servingSize: serving.size,
      servingUnit: serving.unit,
      converted: true,
      factor: 100 / ml,
    };
  }
  return {
    declared,
    per100: null,
    servingSize: serving.size ?? null,
    servingUnit: serving.unit ?? null,
    converted: false,
    factor: null,
  };
}

/**
 * Convert one per-serving amount to per 100 g / 100 ml. Returns null when
 * the conversion is not reliable (no serving size, bad value, already
 * per-100 label, unknown unit).
 */
export function perServingToPer100(value, serving, factor) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  if (isAlreadyPer100(serving)) return null;
  if (typeof factor === 'number' && Number.isFinite(factor)) {
    return (value * factor);
  }
  const grams = servingSizeInGrams(serving);
  if (grams) return (value * 100) / grams;
  const ml = servingSizeInMl(serving);
  if (ml) return (value * 100) / ml;
  return null;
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
const COMPARISON_MARKERS = { '<': '<', '>': '>', '~': '~' };

export function comparisonMarker(comparison) {
  return COMPARISON_MARKERS[comparison] || '';
}

export function formatNutritionValue(value, unit, comparison) {
  if (value == null || value === '') return '-';
  const rounded = typeof value === 'number' ? roundNutrition(value) : value;
  const marker = COMPARISON_MARKERS[comparison] || '';
  return `${marker}${rounded}${unit ? ` ${unit}` : ''}`;
}
