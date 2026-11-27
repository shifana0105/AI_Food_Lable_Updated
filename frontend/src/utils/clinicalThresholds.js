/**
 * Clinical reference thresholds used to turn a raw lab number (or a
 * plain self-reported severity) into one normalized severity tier:
 * 'mild' | 'moderate' | 'severe'. Every downstream scoring rule in
 * personalization.js consumes this single normalized tier, regardless
 * of whether it came from an actual number or a self-report — keeping
 * the scoring logic simple while keeping the classification itself
 * medically grounded.
 *
 * Sources (all standard, stable, non-controversial guideline values):
 *   - Blood pressure stages: American Heart Association / ACC
 *     ("Understanding Blood Pressure Readings", heart.org).
 *   - HbA1c / fasting glucose bands: American Diabetes Association
 *     Standards of Care (diagnostic + treatment-target ranges).
 *   - Cholesterol bands: NCEP ATP III (National Cholesterol Education
 *     Program), the reference most U.S. labs still report against.
 *   - BMI categories: WHO adult BMI classification.
 *   - Added sugar for children: AHA 2016 scientific statement
 *     (children/teens 2-18: added sugar under ~25g/day).
 *
 * This tool does not diagnose or treat anyone — it only classifies a
 * number the user already has (e.g. from a lab report or home monitor)
 * into a severity band, the same way the plain-language chart on the
 * back of a home BP monitor would.
 */

function clamp(tier) {
  return ['mild', 'moderate', 'severe'].includes(tier) ? tier : 'moderate';
}

/** AHA blood pressure staging → severity tier. */
export function classifyBloodPressure({ systolic, diastolic }) {
  if (systolic == null && diastolic == null) return null;
  const sys = systolic ?? 0;
  const dia = diastolic ?? 0;
  if (sys >= 180 || dia >= 120) return 'severe'; // Hypertensive crisis
  if (sys >= 140 || dia >= 90) return 'severe';  // Stage 2
  if (sys >= 130 || dia >= 80) return 'moderate'; // Stage 1
  if (sys >= 120) return 'mild'; // Elevated
  return 'mild'; // Normal but condition still flagged by the user
}

/**
 * ADA-based diabetes control classification. Accepts either HbA1c (%)
 * or fasting glucose (mg/dL) — HbA1c takes priority if both are given
 * since it reflects a longer control window.
 */
export function classifyDiabetes({ hba1c, fastingGlucose }) {
  if (typeof hba1c === 'number') {
    if (hba1c < 7.0) return 'mild';       // ADA target for most adults
    if (hba1c <= 8.5) return 'moderate';
    return 'severe';
  }
  if (typeof fastingGlucose === 'number') {
    if (fastingGlucose <= 130) return 'mild';  // ADA fasting target 80-130
    if (fastingGlucose <= 180) return 'moderate';
    return 'severe';
  }
  return null;
}

/** NCEP ATP III total cholesterol banding. */
export function classifyCholesterol({ totalCholesterol, ldl }) {
  if (typeof ldl === 'number') {
    if (ldl < 130) return 'mild';       // optimal/near-optimal
    if (ldl < 190) return 'moderate';   // borderline-high/high
    return 'severe';                    // very high
  }
  if (typeof totalCholesterol === 'number') {
    if (totalCholesterol < 200) return 'mild';
    if (totalCholesterol < 240) return 'moderate';
    return 'severe';
  }
  return null;
}

/** WHO adult BMI categories, derived from data already collected. */
export function classifyBMI(bmi) {
  if (typeof bmi !== 'number' || Number.isNaN(bmi)) return null;
  if (bmi < 18.5) return 'underweight';
  if (bmi < 25) return 'normal';
  if (bmi < 30) return 'overweight';
  if (bmi < 35) return 'obese1';
  if (bmi < 40) return 'obese2';
  return 'obese3';
}

/** Maps a BMI category to the same mild/moderate/severe tier used elsewhere. */
export function bmiToSeverity(bmiCategory) {
  if (bmiCategory === 'overweight') return 'mild';
  if (bmiCategory === 'obese1') return 'moderate';
  if (bmiCategory === 'obese2' || bmiCategory === 'obese3') return 'severe';
  return null;
}

/** CKD stage grouping → severity tier (sodium/protein restriction scales with stage). */
export function classifyKidneyStage(stage) {
  if (stage === 'stage1_2') return 'mild';
  if (stage === 'stage3') return 'moderate';
  if (stage === 'stage4_5') return 'severe';
  return 'moderate'; // unsure/unspecified — assume caution
}

/**
 * Resolves a condition's final severity tier: prefer a number-derived
 * classification, fall back to the user's self-reported tier, and
 * default to 'moderate' if neither is present (a condition was
 * selected at all, so treat it as clinically relevant by default
 * rather than silently ignoring it).
 */
export function resolveSeverity(computedTier, selfReportedTier) {
  if (computedTier) return clamp(computedTier);
  if (selfReportedTier) return clamp(selfReportedTier);
  return 'moderate';
}

export const SEVERITY_WEIGHT = {
  mild: 1.0,
  moderate: 1.5,
  severe: 2.2,
};

// AHA 2016: children/teens (2-18) should keep added sugar under ~25g/day
// and are advised to minimize added sugar generally — meaningfully
// stricter than general adult guidance used elsewhere in this app.
export const CHILD_AGE_CUTOFF = 18;
export const SENIOR_AGE_CUTOFF = 65;
