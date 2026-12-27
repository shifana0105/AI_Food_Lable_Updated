/**
 * Daily Value / reference intake tables.
 *
 * Supported standards:
 *  - FDA: US 2016 label update (sodium 2300 mg, fiber 28 g,
 *    saturated fat 20 g, added sugars 50 g).
 *  - EU: EU Reference Intakes for an average adult (Regulation
 *    1169/2011) — energy 2000 kcal, fat 70 g, saturates 20 g,
 *    carbohydrate 260 g, sugars 90 g, protein 50 g.
 *  - FSSAI: India FSS (Labelling and Display) Regulations 2020 adult
 *    references — energy 2000 kcal, total fat 67 g, saturated fat 22 g,
 *    trans fat 2 g, added sugar 50 g, sodium 2000 mg (5 g salt).
 *    Protein, carbohydrate, total sugars and fibre use ICMR-NIN RDA
 *    values that vary by age, sex and activity, so no fixed number is
 *    assumed here. FSSAI %RDA is declared per serve, not per 100 g.
 *
 * The standard must come from the label itself. When no standard can be
 * identified, percentDV() returns null instead of silently using FDA.
 */

export const DAILY_VALUE_STANDARDS = {
  FDA: {
    energy: 2000, // kcal
    fat: 78, // g
    saturatedFat: 20, // g
    sodium: 2300, // mg
    fiber: 28, // g
    addedSugar: 50, // g
    totalSugars: null, // no FDA %DV for total sugars
    protein: 50, // g
    cholesterol: 300, // mg
  },
  EU: {
    energy: 2000,
    fat: 70,
    saturatedFat: 20,
    sodium: null, // EU uses salt, not sodium
    fiber: null, // EU has no mandatory fibre RI
    addedSugar: null,
    totalSugars: 90,
    protein: 50,
    cholesterol: null,
  },
  FSSAI: {
    energy: 2000,
    fat: 67,
    saturatedFat: 22,
    transFat: 2,
    addedSugar: 50,
    sodium: 2000,
    totalSugars: null,
    carbohydrates: null,
    fiber: null,
    protein: null,
    cholesterol: null,
  },
};

// Backwards-compatible FDA table.
export const DAILY_VALUES = DAILY_VALUE_STANDARDS.FDA;

/** Detect the standard printed on the label text, or null when unknown. */
export function resolveDailyValueStandard(text) {
  const low = String(text || '').toLowerCase();
  if (!low) return null;
  if (
    /\bfssai\b|\bicmr\b|%\s*rda\b|\brda\s*%|recommended\s+dietary\s+allowance/.test(low)
  ) {
    return 'FSSAI';
  }
  if (/%\s*ri\b|\bri\s*\*|reference\s+intake|%\s*reference/.test(low)) return 'EU';
  if (/daily\s+value|%\s*dv\b|\bdv\s*%|\bfda\b/.test(low)) return 'FDA';
  return null;
}

/**
 * @param {number} value - nutrient amount in the SAME unit as the
 *   reference (e.g. sodium in mg, everything else in g)
 * @param {string} key - nutrient key in DAILY_VALUE_STANDARDS
 * @param {'FDA'|'EU'|'FSSAI'|null} standard - label standard; never guessed
 * @returns {number|null} whole-number percent, or null when unknown
 */
export function percentDV(value, key, standard = null) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null;
  if (!standard || !DAILY_VALUE_STANDARDS[standard]) return null;
  const reference = DAILY_VALUE_STANDARDS[standard][key];
  if (typeof reference !== 'number' || reference <= 0) return null;
  return Math.round((value / reference) * 100);
}

/** FDA's own published rule of thumb for reading %DV. */
export function dvTier(pct) {
  if (pct == null) return null;
  if (pct <= 5) return 'low';
  if (pct >= 20) return 'high';
  return 'moderate';
}
