/**
 * FDA %Daily Value reference amounts (2016 label update, in effect
 * since 2020/2021) — used to compute the %DV bars on the Nutrition
 * Facts panel. Source: FDA "Daily Value on the Nutrition and
 * Supplement Facts Labels" (fda.gov/media/135301), current as of the
 * most recent label overhaul: sodium DV lowered to 2,300mg, fiber
 * raised to 28g, added sugars given a DV for the first time (50g).
 *
 * The FDA's own interpretation guide is used for the Low/Moderate/High
 * tiering: 5% DV or less = Low, 20% DV or more = High.
 */

export const DAILY_VALUES = {
  energy: 2000, // kcal — conventional reference used for %DV context, not itself FDA-mandated on the label
  fat: 78, // g
  saturatedFat: 20, // g
  sodium: 2300, // mg
  fiber: 28, // g
  addedSugar: 50, // g
  protein: 50, // g
  cholesterol: 300, // mg
};

/**
 * @param {number} value - the nutrient amount actually present (in the
 *   SAME unit as the DV reference — see DAILY_VALUES comments per key)
 * @param {keyof DAILY_VALUES} key
 * @returns {number|null} percent of daily value, rounded to whole number
 */
export function percentDV(value, key) {
  const reference = DAILY_VALUES[key];
  if (!reference || typeof value !== 'number' || Number.isNaN(value)) return null;
  return Math.round((value / reference) * 100);
}

/**
 * FDA's own published rule of thumb for reading %DV.
 * @param {number|null} pct
 * @returns {'low'|'moderate'|'high'|null}
 */
export function dvTier(pct) {
  if (pct == null) return null;
  if (pct <= 5) return 'low';
  if (pct >= 20) return 'high';
  return 'moderate';
}
