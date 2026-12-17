import { useState, useEffect, useMemo } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, TouchableOpacity, useWindowDimensions, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { getProfile, findAlternatives } from '../services/api';
import { computePersonalizedMatch, personalizeAlternative, hasDietConflict, FACTOR_CATEGORY_KEYS, MATCH_LEVEL_KEYS } from '../utils/personalization';
import { nutrientLabelKey, warningToMessage } from '../i18n/analysis';
import { classifyNovaGroup, classifyIngredient } from '../utils/novaClassifier';
import { percentDV, dvTier, resolveDailyValueStandard } from '../utils/dailyValues';
import { buildAllergenStatus } from '../utils/allergenMatch';
import {
  formatNutritionValue,
  comparisonMarker,
  perServingToPer100,
  roundNutrition,
  resolveNutritionBasis,
} from '../utils/nutritionBasis';
import { useI18n } from '../i18n';
import ProductChat from '../components/ProductChat';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, VIBRANT, STATUS } from '../constants/theme';

// Keys match the backend's parsed_label.nutrition shape exactly
// (see ocr-service/backend/app/services/nutrition_pipeline.py).
const NUTRIENT_ROWS = [
  { key: 'energy', labelKey: 'nutrient_energy', unit: 'kcal' },
  { key: 'protein', labelKey: 'nutrient_protein', unit: 'g' },
  { key: 'carbohydrates', labelKey: 'nutrient_carbohydrates', unit: 'g' },
  { key: 'sugars', labelKey: 'nutrient_sugars', unit: 'g' },
  { key: 'added_sugar', labelKey: 'nutrient_added_sugar', unit: 'g' },
  { key: 'fat', labelKey: 'nutrient_fat', unit: 'g' },
  { key: 'saturated_fat', labelKey: 'nutrient_saturated_fat', unit: 'g' },
  { key: 'trans_fat', labelKey: 'nutrient_trans_fat', unit: 'g' },
  { key: 'fiber', labelKey: 'nutrient_fiber', unit: 'g' },
  { key: 'sodium', labelKey: 'nutrient_sodium', unit: 'g' },
  { key: 'cholesterol', labelKey: 'nutrient_cholesterol', unit: 'mg' },
];

// Vitamin/mineral entries come from the backend as { value, unit }
// objects (see ocr-service/backend/app/services/micronutrient_parser.py).
// Turns one into a readable "1000 mcg" string, or null when there's no
// usable value to show (so the item can be omitted instead of rendering
// "[object Object]").
function formatMicronutrientValue(entry) {
  if (entry == null) return null;
  if (typeof entry === 'string' || typeof entry === 'number') {
    return String(entry);
  }
  if (typeof entry === 'object') {
    const { value, unit } = entry;
    if (value == null || value === '') return null;
    return unit ? `${value} ${unit}` : String(value);
  }
  return null;
}

// "vitamin_a" -> "Vitamin A", "vitamin_b12" -> "Vitamin B12"
function formatMicronutrientLabel(name) {
  return String(name)
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

// Reuses the app-wide semantic status colors (theme.js) instead of
// redefining the same good/moderate/high hex values locally — this
// used to be its own hand-coded copy, duplicated with the near-
// identical DV_TIER_COLORS right below it.
const STATUS_COLORS = {
  good: STATUS.good,
  moderate: STATUS.moderate,
  high: STATUS.high,
  neutral: STATUS.neutral,
};

// FDA's own %DV interpretation: 5% or less = Low, 20%+ = High.
// dvTier() returns 'low'/'moderate'/'high' (not 'good'), so this
// keeps its own key names while still pointing at the same
// centralized color values as STATUS_COLORS above.
const DV_TIER_COLORS = {
  low: STATUS.good,
  moderate: STATUS.moderate,
  high: STATUS.high,
};

// %DV rows read the values in the label's own declared basis, so the
// quantity shown and the %DV always refer to the same serving basis.
// A missing nutrient is skipped (never rendered as 0% DV).
//
// Total sugars are NOT shown as added/free sugars: added sugars use the
// added_sugar entry (FDA DV 50 g), while the EU standard applies its RI
// to total sugars (90 g).
const DV_ROWS_FDA = [
  { key: 'fiber', labelKey: 'nutrient_dietary_fibre', nutritionKey: 'fiber', unit: 'g', refKey: 'fiber', goodWhenHigh: true },
  { key: 'sodium', labelKey: 'nutrient_sodium', nutritionKey: 'sodium', unit: 'mg', refKey: 'sodium', toMg: true },
  { key: 'addedSugar', labelKey: 'nutrient_added_sugar', nutritionKey: 'added_sugar', unit: 'g', refKey: 'addedSugar' },
  { key: 'saturatedFat', labelKey: 'nutrient_saturated_fat', nutritionKey: 'saturated_fat', unit: 'g', refKey: 'saturatedFat' },
];

const DV_ROWS_EU = [
  { key: 'totalSugars', labelKey: 'nutrient_sugars', nutritionKey: 'sugars', unit: 'g', refKey: 'totalSugars' },
  { key: 'saturatedFat', labelKey: 'nutrient_saturated_fat', nutritionKey: 'saturated_fat', unit: 'g', refKey: 'saturatedFat' },
];

// FSSAI lists the adult reference values fixed in the 2020 labelling
// regulations (energy, fat, saturated fat, trans fat, added sugar, sodium).
// Protein, carbohydrate and total sugars use ICMR-NIN RDA values that vary
// by age, sex and activity, so they are intentionally not given a fixed %RDA.
const DV_ROWS_FSSAI = [
  { key: 'energy', labelKey: 'nutrient_energy', nutritionKey: 'energy', unit: 'kcal', refKey: 'energy' },
  { key: 'fat', labelKey: 'nutrient_fat', nutritionKey: 'fat', unit: 'g', refKey: 'fat' },
  { key: 'saturatedFat', labelKey: 'nutrient_saturated_fat', nutritionKey: 'saturated_fat', unit: 'g', refKey: 'saturatedFat' },
  { key: 'transFat', labelKey: 'nutrient_trans_fat', nutritionKey: 'trans_fat', unit: 'g', refKey: 'transFat' },
  { key: 'addedSugar', labelKey: 'nutrient_added_sugar', nutritionKey: 'added_sugar', unit: 'g', refKey: 'addedSugar' },
  { key: 'sodium', labelKey: 'nutrient_sodium', nutritionKey: 'sodium', unit: 'mg', refKey: 'sodium', toMg: true },
];

// Quick Facts strip config: status is derived from the validated,
// always-numeric per-100g ml_features (so a missing per-serving value
// never breaks the dot), while the number shown is the more relatable
// per-serving value from parsed_label.nutrition when available.
const QUICK_FACTS = [
  {
    key: 'energy', nutritionKey: 'energy', featureKey: 'energy_100g', labelKey: 'facts_energy',
    status: (v) => (v > 400 ? 'high' : v > 150 ? 'moderate' : 'good'),
  },
  {
    key: 'sugars', nutritionKey: 'sugars', featureKey: 'sugars_100g', labelKey: 'facts_sugar',
    status: (v) => (v > 22.5 ? 'high' : v > 5 ? 'moderate' : 'good'),
  },
  {
    key: 'saturated_fat', nutritionKey: 'saturated_fat', featureKey: 'saturated-fat_100g', labelKey: 'facts_saturated_fat',
    status: (v) => (v > 5 ? 'high' : v > 1.5 ? 'moderate' : 'good'),
  },
  {
    key: 'sodium', nutritionKey: 'sodium', featureKey: 'sodium_100g', labelKey: 'facts_sodium',
    status: (v) => (v > 1.2 ? 'high' : v > 0.3 ? 'moderate' : 'good'),
  },
  {
    key: 'protein', nutritionKey: 'protein', featureKey: 'proteins_100g', labelKey: 'facts_protein',
    status: (v) => (v >= 10 ? 'good' : v >= 5 ? 'moderate' : 'neutral'),
  },
];

function generalVerdict(score, t) {
  if (score == null) return t('result_verdictNoData');
  if (score >= 80) return t('result_verdictExcellent');
  if (score >= 65) return t('result_verdictGood');
  if (score >= 50) return t('result_verdictModerate');
  if (score >= 35) return t('result_verdictNotIdeal');
  return t('result_verdictTreat');
}

// Builds the single headline verdict shown at the very top — the one
// sentence that answers "should I eat this", so the user never has to
// piece it together themselves from raw numbers.
function buildVerdict({ hasProfile, match, generalScore }, t) {
  if (hasProfile && match) {
    if (match.unsafe) {
      return {
        title: t('result_verdictBestAvoided'),
        subtitle: match.negatives[0] ? t(match.negatives[0].key, match.negatives[0].vars) : t('result_conflictProfile'),
        tone: 'danger',
      };
    }
    if (match.score == null) {
      return {
        title: t('result_notEnoughData'),
        subtitle: generalVerdict(generalScore, t),
        tone: 'neutral',
      };
    }
    const negative = match.negatives[0];
    const positive = match.positives[0];
    const titleKeys = {
      'Excellent Match': 'result_fitGreat',
      'Good Match': 'result_fitGood',
      'Fair Match': 'result_fitFair',
      'Poor Match': 'result_fitPoor',
      'Not Recommended': 'result_fitAvoid',
    };
    return {
      title: t(titleKeys[match.level] || 'result_fitFair'),
      subtitle: negative
        ? t(negative.key, negative.vars)
        : positive
          ? t(positive.key, positive.vars)
          : generalVerdict(generalScore, t),
      tone: ['Excellent Match', 'Good Match'].includes(match.level)
        ? 'good'
        : match.level === 'Fair Match'
          ? 'moderate'
          : 'danger',
    };
  }
  return {
    title:
      generalScore == null ? t('result_notEnoughData') :
      generalScore >= 80 ? t('result_excellentChoice') :
      generalScore >= 65 ? t('result_goodChoice') :
      generalScore >= 50 ? t('result_fineModeration') :
      generalScore >= 35 ? t('result_notIdeal') : t('result_bestAvoided'),
    subtitle: generalVerdict(generalScore, t),
    tone: generalScore == null ? 'neutral' : generalScore >= 65 ? 'good' : generalScore >= 40 ? 'moderate' : 'danger',
  };
}

export default function ResultScreen({ route, navigation }) {
  const { t } = useI18n();
  const { rawText = '', imageUri, result } = route.params ?? {};
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && width >= 860;

  const [profile, setProfile] = useState(null);
  const [showFullNutrition, setShowFullNutrition] = useState(false);
  const [showRaw, setShowRaw] = useState(false);

  useEffect(() => {
    let mounted = true;
    getProfile().then((p) => {
      if (mounted) setProfile(p);
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  const parsed = result?.parsed_label ?? {};
  const analysis = result?.analysis ?? {};
  const features = result?.ml_features ?? {};
  const ocrConfidence = result?.ocr?.average_confidence ?? null;

  const productName = parsed.product_name || parsed.brand || t('result_unidentified');
  const brand = parsed.brand || '';

  const nutrition = parsed.nutrition || {};
  const ingredients = parsed.ingredients || [];
  const allergens = parsed.allergens || [];
  const vitamins = parsed.vitamins || {};
  const minerals = parsed.minerals || {};

  const warnings = analysis?.warnings ?? [];
  const visibleNutrients = NUTRIENT_ROWS.filter((row) => nutrition[row.key]?.value != null);

  // Which basis did the label actually declare? (per serving, per 100 g,
  // per 100 ml, per container). The printed values in parsed.nutrition are
  // always in this declared basis; ml_features are per-100 values only
  // when the backend marked a reliable conversion.
  const basis = resolveNutritionBasis(parsed);
  const declaredBasis = basis.declared || 'per_serving';
  const per100Basis = basis.per100; // 'per_100g' | 'per_100ml' | null
  const servingLabel = basis.servingSize
    ? `${basis.servingSize}${basis.servingUnit || 'g'}`
    : null;

  // Daily Value standard: detected on the label, else unknown (no guessing).
  const detectedStandard = parsed.label_standard && parsed.label_standard !== 'unknown'
    ? parsed.label_standard
    : resolveDailyValueStandard(rawText);
  const dvStandard = detectedStandard || null;
  const dvStandardKey = detectedStandard === 'FSSAI'
    ? 'dv_standard_fssai'
    : detectedStandard === 'EU'
      ? 'dv_standard_eu'
      : detectedStandard === 'FDA'
        ? 'dv_standard_fda'
        : 'dv_standard_unknown';

  const declaredBasisLabel = declaredBasis === 'per_100g'
    ? t('result_basis_per100g')
    : declaredBasis === 'per_100ml'
      ? t('result_basis_per100ml')
      : declaredBasis === 'per_container'
        ? t('result_basis_perContainer')
        : servingLabel
          ? t('result_perServing', { size: servingLabel })
          : t('serving_type_per_serving');

  // FSSAI declares %RDA per serve, not per 100 g.  Do not compute a
  // per-100 g percentage and present it as FSSAI %RDA when the label is
  // declared per 100 g/ml.  With no identified standard, show no %DV at all.
  const fssaiPerServeUnavailable =
    detectedStandard === 'FSSAI' && !['per_serving', 'per_container'].includes(declaredBasis);
  const dvRows = detectedStandard === 'FSSAI'
    ? (fssaiPerServeUnavailable ? [] : DV_ROWS_FSSAI)
    : detectedStandard === 'EU'
      ? DV_ROWS_EU
      : detectedStandard === 'FDA'
        ? DV_ROWS_FDA
        : [];

  // Convert one printed nutrition entry to the unit its DV reference uses.
  const dvQuantity = (entry, toMg) => {
    if (!entry || typeof entry.value !== 'number' || !Number.isFinite(entry.value)) return null;
    const unit = String(entry.unit || '').toLowerCase();
    if (toMg) {
      if (unit === 'mg') return entry.value;
      if (unit === 'g') return entry.value * 1000;
      return null;
    }
    if (unit === 'g') return entry.value;
    if (unit === 'mg') return entry.value / 1000;
    return null;
  };

  // [name, formatted display string] pairs, omitting any vitamin/mineral
  // with no usable value instead of ever rendering "[object Object]".
  const visibleVitamins = Object.entries(vitamins)
    .map(([name, entry]) => [name, formatMicronutrientValue(entry)])
    .filter(([, display]) => display != null);
  const visibleMinerals = Object.entries(minerals)
    .map(([name, entry]) => [name, formatMicronutrientValue(entry)])
    .filter(([, display]) => display != null);

  const hasProfile = !!profile;
  const match = useMemo(() => {
    if (!result || !profile) return null;
    return computePersonalizedMatch(profile, result);
  }, [result, profile]);

  const verdict = useMemo(
    () => buildVerdict({ hasProfile, match, generalScore: analysis.general_score }, t),
    [hasProfile, match, analysis.general_score, t]
  );

  // Offer real alternatives whenever this product scored poorly —
  // either on the general Health Score or, more importantly, for this
  // specific user (unsafe or a weak personalized match).
  const showAlternatives =
    ['C', 'D', 'E'].includes((analysis.nutrition_grade || '').toUpperCase()) ||
    (match && (match.unsafe || match.score < 65));

  // One merged, prioritized "why" list: personalized reasons first
  // (they're the more specific, more actionable signal), then general
  // reasons, deduplicated by text, capped so the page stays scannable.
  const insights = useMemo(() => {
    const seen = new Set();
    const items = [];
    const add = (text, kind, source) => {
      const key = text.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      items.push({ text, kind, source });
    };
    if (match) {
      match.negatives.forEach((r) => add(t(r.key, r.vars), 'negative', 'you'));
      match.positives.forEach((r) => add(t(r.key, r.vars), 'positive', 'you'));
    }
    (analysis.negative_reasons || []).forEach((raw) => {
      const key = nutrientLabelKey(raw);
      add(key ? t(key) : raw, 'negative', 'general');
    });
    (analysis.positive_reasons || []).forEach((raw) => {
      const key = nutrientLabelKey(raw);
      add(key ? t(key) : raw, 'positive', 'general');
    });
    return items.slice(0, 8);
  }, [match, analysis, t]);

  // Scopes NutriBot to this exact scan — grounded in the same real data
  // shown on this page, so it can't hallucinate different numbers.
  const productContext = useMemo(() => ({
    name: productName,
    brand,
    generalScore: analysis.general_score ?? null,
    grade: analysis.nutrition_grade ?? null,
    personalScore: match && !match.unsafe ? match.score : null,
    matchLevel: match?.level ?? null,
    matchReasons: [...(match?.negatives || []), ...(match?.positives || [])].slice(0, 10).map((r) => r.text),
    nutritionPer100g: {
      energy: features.energy_100g ?? null,
      sugars: features.sugars_100g ?? null,
      saturatedFat: features['saturated-fat_100g'] ?? null,
      sodium: features.sodium_100g ?? null,
      protein: features.proteins_100g ?? null,
    },
    ingredients: ingredients.slice(0, 30),
    allergens,
  }), [productName, brand, analysis, match, features, ingredients, allergens]);

  const userAllergySet = new Set((profile?.allergies || []).map((a) => a.toLowerCase()));
  const lowConfidence = typeof ocrConfidence === 'number' && ocrConfidence > 0 && ocrConfidence < 0.6;

  const isPer100Declared = declaredBasis === 'per_100g' || declaredBasis === 'per_100ml';

  const quickFacts = QUICK_FACTS.map((fact) => {
    const featureVal = features[fact.featureKey];
    const hasFeature = typeof featureVal === 'number' && Number.isFinite(featureVal);
    const entry = nutrition[fact.nutritionKey];
    const hasEntry = entry && typeof entry.value === 'number' && Number.isFinite(entry.value);
    if (!hasFeature && !hasEntry) return null;
    const status = hasFeature ? fact.status(featureVal) : 'neutral';
    // Prefer the printed value (keeps its operator, e.g. "<1 g") and show
    // its real basis. Only fall back to the per-100 feature when no printed
    // value exists.
    const display = hasEntry
      ? {
          text: formatNutritionValue(entry.value, entry.unit || fact.unit, entry.comparison),
          basis: isPer100Declared ? declaredBasis : 'serving',
        }
      : {
          text: `${roundNutrition(featureVal)}${fact.nutritionKey === 'energy' ? 'kcal' : 'g'}`,
          basis: per100Basis || 'per_100g',
        };
    return { ...fact, status, display };
  }).filter(Boolean);

  // NOVA processing classification — see utils/novaClassifier.js for
  // the full methodology and its one documented departure from strict
  // textbook NOVA (a mild/heavy marker tier).
  const novaResult = useMemo(() => classifyNovaGroup(ingredients), [ingredients]);

  // Recorded once, at the moment this result is first shown — the
  // scan itself doesn't carry a server timestamp, and this is the
  // moment that's actually true for the user ("scanned just now").
  const [scanTimestamp] = useState(() => new Date());
  const scanTimeLabel = scanTimestamp.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  // Priority Health Signals: allergy status first (always shown, since
  // it's the single most safety-critical fact), then the single
  // highest-impact personalized factor, shown with the real measured
  // number and its %DV so it reads as a specific clinical finding
  // rather than a vague warning.
  const priorityHealthSignals = useMemo(() => {
    const signals = [];
    const userAllergies = profile?.allergies || [];

    // Allergy status: distinguishes actual match / cross-contact /
    // no matching ingredient / insufficient label information.
    if (userAllergies.length > 0) {
      const status = buildAllergenStatus(userAllergies, parsed);
      if (status?.conflict) {
        const allergyReason = match?.negatives?.find(
          (n) => n.key === 'r_allergy_contains' || n.key === 'r_allergy_mayContain'
        );
        signals.push({
          tone: 'danger',
          title: t(status.titleKey),
          body: allergyReason
            ? t(allergyReason.key, allergyReason.vars)
            : t(status.bodyKey, status.vars),
        });
      } else if (status) {
        signals.push({
          tone: status.tone === 'good' ? 'neutral' : status.tone,
          title: t(status.titleKey),
          body: t(status.bodyKey, status.vars),
        });
      }
    }

    // Highest-impact negative factor with a real printed value attached,
    // shown in the label's declared basis (never mislabelled per 100 g).
    const topNegative = match?.factors?.find((f) => f.sentiment === 'negative' && f.category !== 'allergy');
    if (topNegative) {
      const isSodium = /sodium/i.test(topNegative.key);
      const isSugar = /sugar/i.test(topNegative.key) && !/low_sugar|low_satfat/i.test(topNegative.key);
      const isSatFat = /satfat/i.test(topNegative.key);
      let dvInfo = null;
      if (isSodium) {
        const mgRaw = dvQuantity(nutrition.sodium, true);
        if (mgRaw != null) {
          const mg = roundNutrition(mgRaw);
          const hasBpCondition = (profile?.diseases || []).some((d) => d === 'Blood Pressure' || d === 'Heart Disease');
          const canUseStandard =
            (detectedStandard === 'FDA' || detectedStandard === 'FSSAI') &&
            !fssaiPerServeUnavailable;
          if (canUseStandard) {
            const sodiumReference = hasBpCondition
              ? 1500
              : detectedStandard === 'FSSAI'
                ? 2000
                : 2300;
            const pct = Math.round((mgRaw / sodiumReference) * 100);
            dvInfo = t('result_dvSodiumBasis', {
              mg,
              basis: declaredBasisLabel,
              pct,
              reference: hasBpCondition
                ? t('result_dvSodiumPersonal')
                : detectedStandard === 'FSSAI'
                  ? t('result_dvSodiumFssai')
                  : t('result_dvSodiumDaily'),
            });
          } else {
            dvInfo = t('result_dvSodiumBasisNoPct', { mg, basis: declaredBasisLabel });
          }
        }
      } else if (isSugar) {
        const entry = nutrition.sugars;
        if (entry && typeof entry.value === 'number') {
          dvInfo = t('result_dvTotalSugar', {
            value: formatNutritionValue(entry.value, entry.unit, entry.comparison),
            basis: declaredBasisLabel,
          });
        }
      } else if (isSatFat) {
        const entry = nutrition.saturated_fat;
        const grams = dvQuantity(entry, false);
        if (grams != null) {
          const pct = (detectedStandard === 'FDA' || detectedStandard === 'EU')
            ? percentDV(grams, 'saturatedFat', dvStandard)
            : null;
          dvInfo = pct != null
            ? t('result_dvSatFatBasis', {
                value: formatNutritionValue(entry.value, entry.unit, entry.comparison),
                basis: declaredBasisLabel,
                pct,
              })
            : t('result_dvSatFatBasisNoPct', {
                value: formatNutritionValue(entry.value, entry.unit, entry.comparison),
                basis: declaredBasisLabel,
              });
        }
      }
      signals.push({
        tone: 'warning',
        title: t(topNegative.key, topNegative.vars),
        body: dvInfo || t(topNegative.key, topNegative.vars),
        priority: Math.abs(topNegative.points) >= 15 ? t('result_highPriority') : null,
      });
    }

    return signals;
  }, [profile, match, parsed, nutrition, dvStandard, detectedStandard, fssaiPerServeUnavailable, declaredBasisLabel, t]);

  // "Better Matches for You" — a small inline preview of real
  // alternative products (same Open Food Facts search the full Compare
  // screen uses), so a poor match doesn't dead-end without a next step
  // right here on the result page. Personalized the same way as the
  // full Compare screen: reuses computePersonalizedMatch via the
  // personalizeAlternative adapter, so "better" means "better for
  // this user", not just "a higher Nutri-Score".
  const [betterMatches, setBetterMatches] = useState({ status: 'idle', alternatives: [] });
  useEffect(() => {
    // Only requires SOME identifying signal (a real name OR at least
    // one ingredient) — the backend's ingredient-based fallback search
    // (see openFoodFactsService.js) specifically exists to handle a
    // generic/unreadable product name, so this must not block on that
    // case the way it used to; it would defeat the fallback entirely.
    if (!showAlternatives || (!productName && ingredients.length === 0)) return;
    let mounted = true;
    setBetterMatches({ status: 'loading', alternatives: [] });
    findAlternatives(productName, analysis.nutrition_grade, ingredients)
      .then((res) => {
        if (!mounted) return;
        const raw = res?.alternatives || [];
        let ranked = raw;
        if (profile) {
          ranked = raw
            .map((alt) => personalizeAlternative(profile, alt))
            .filter((alt) => !alt.personalizedMatch.unsafe)
            .filter((alt) => !hasDietConflict(alt.personalizedMatch))
            .sort((a, b) => (b.personalizedMatch.score ?? 0) - (a.personalizedMatch.score ?? 0));
        }
        setBetterMatches({ status: 'done', alternatives: ranked.slice(0, 2) });
      })
      .catch(() => {
        if (mounted) setBetterMatches({ status: 'error', alternatives: [] });
      });
    return () => { mounted = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showAlternatives, productName, profile]);

  // %DV rows in the label's declared basis. Missing values are skipped.
  const dvDisplayRows = dvRows.map((row) => {
    const entry = nutrition[row.nutritionKey];
    const qty = dvQuantity(entry, row.toMg);
    if (qty == null) return null;
    const displayValue = row.toMg ? Math.round(qty) : qty;
    const pct = percentDV(qty, row.refKey, dvStandard);
    const tier = dvTier(pct);
    const comparison = entry.comparison || null;
    const marker = comparisonMarker(comparison);
    return {
      ...row,
      displayText: formatNutritionValue(displayValue, row.unit, comparison),
      pct,
      pctPrefix: comparison === '<' ? '<' : comparison === '>' ? '>' : comparison === '~' ? '~' : '',
      tier,
      marker,
    };
  }).filter((row) => row && row.pct != null);

  if (!result) {
    return (
      <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
        <View style={styles.emptyState}>
          <Text style={styles.emptyStateTitle}>{t('result_noScan')}</Text>
          <Text style={styles.emptyStateBody}>{t('result_noScanBody')}</Text>
          <TouchableOpacity style={styles.button} onPress={() => navigation.navigate('MainTabs', { screen: 'Scan' })} accessibilityRole="button">
            <Text style={styles.buttonText}>{t('result_scanLabel')}</Text>
          </TouchableOpacity>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      <View style={isDesktop ? styles.topRow : undefined}>
        {imageUri ? (
          <Image source={{ uri: imageUri }} style={[styles.image, isDesktop && styles.imageDesktop]} resizeMode="cover" />
        ) : null}

        {/* ================= HERO: verdict + score ================= */}
        <View style={[styles.heroCard, isDesktop && styles.heroCardDesktop]}>
          <LinearGradient colors={[COLORS.primary, '#3C2A21']} style={styles.heroGradient}>
            <Text style={styles.productName}>{productName}</Text>
            {brand ? <Text style={styles.brandText}>{brand}</Text> : null}
            {parsed.serving?.size ? (
              <Text style={styles.servingText}>
                {t('result_serving')}: {parsed.serving.size}{parsed.serving.unit || 'g'} · {parsed.serving.type ? t(`serving_type_${parsed.serving.type}`) : t('serving_type_per_serving')}
              </Text>
            ) : null}

            <View style={styles.metaRow}>
              {typeof ocrConfidence === 'number' ? (
                <View style={[styles.metaPill, ocrConfidence >= 0.85 ? styles.metaPillGood : ocrConfidence >= 0.6 ? styles.metaPillModerate : styles.metaPillLow]}>
                  <Text style={styles.metaPillText}>{t('result_ocrConfidence', { pct: Math.round(ocrConfidence * 100) })}</Text>
                </View>
              ) : null}
              {novaResult.group != null ? (
                <View style={styles.metaPill}>
                  <Text style={styles.metaPillText}>{t('result_nova', { group: novaResult.group, label: t(novaResult.labelKey) })}</Text>
                </View>
              ) : null}
              <Text style={styles.metaTimestamp}>{t('result_scannedToday', { time: scanTimeLabel })}</Text>
            </View>

            {match?.unsafe ? (
              <View style={styles.safetyAlert}>
                <Text style={styles.safetyAlertText}>
                  ⚠ {match.negatives[0] ? t(match.negatives[0].key, match.negatives[0].vars) : t('result_conflictProfile')}
                </Text>
              </View>
            ) : null}

            <View style={styles.scoreCardsRow}>
              <View style={styles.scoreCard}>
                <Text style={styles.scoreCardLabel}>{t('result_standardNutri')}</Text>
                <Text style={styles.scoreCardGrade}>{t('result_gradeLabel', { grade: (analysis.nutrition_grade || '?').toUpperCase() })}</Text>
                <View style={styles.scoreCardNumberRow}>
                  <Text style={styles.scoreCardNumber}>{analysis.general_score ?? '—'}</Text>
                  <Text style={styles.scoreCardOutOf}>/100</Text>
                </View>
                <Text style={styles.scoreCardCaption}>{t('result_objective')}</Text>
              </View>

              <View style={styles.scoreCardDivider} />

              <View style={styles.scoreCard}>
                <Text style={styles.scoreCardLabel}>{t('result_personalFit')}</Text>
                <Text
                  style={[
                    styles.scoreCardGrade,
                    { color: match?.unsafe ? '#FF8A80' : verdict.tone === 'good' ? '#8FE39A' : verdict.tone === 'moderate' ? '#F0C24B' : verdict.tone === 'danger' ? '#FF8A80' : COLORS.white },
                  ]}
                >
                  {hasProfile ? (match?.unsafe ? t('result_unsafe') : match?.level ? t(MATCH_LEVEL_KEYS[match.level] || 'level_fair') : '—') : t('result_setUpProfile')}
                </Text>
                <View style={styles.scoreCardNumberRow}>
                  <Text style={styles.scoreCardNumber}>
                    {hasProfile ? (match?.unsafe ? '!' : match?.score ?? '—') : '—'}
                  </Text>
                  {hasProfile && !match?.unsafe ? <Text style={styles.scoreCardOutOf}>/100</Text> : null}
                </View>
                <Text style={styles.scoreCardCaption}>{hasProfile ? t('result_calibratedForYou') : t('result_personalizeScore')}</Text>
              </View>
            </View>

            {hasProfile && match && !match.unsafe && typeof analysis.general_score === 'number' && match.score !== analysis.general_score ? (
              <View style={styles.varianceRow}>
                <Text style={[styles.varianceText, { color: match.score >= analysis.general_score ? '#8FE39A' : '#FF8A80' }]}>
                  {match.score >= analysis.general_score ? '↑' : '↓'} {t('result_ptsVariance', { points: Math.abs(match.score - analysis.general_score) })}
                  {match.factors?.[0] ? ` — ${t(match.factors[0].key, match.factors[0].vars)}` : ''}
                </Text>
              </View>
            ) : null}

            {hasProfile && match?.scoreCap != null ? (
              <Text style={styles.capNote}>{t('result_scoreCapped', { cap: match.scoreCap })}</Text>
            ) : null}

            {hasProfile && match?.dimensions ? (
              <View style={styles.suitabilityRow}>
                {[
                  ['suitability_diet', match.dimensions.diet?.status],
                  ['suitability_goal', match.dimensions.healthGoal?.status],
                  ['suitability_allergens', match.dimensions.allergens?.status],
                  ['suitability_conditions', match.dimensions.conditions?.status],
                ].map(([labelKey, status]) => (
                  <Text key={labelKey} style={styles.suitabilityText}>
                    {t(labelKey)}: {t(`suit_status_${status || 'unknown'}`)}
                  </Text>
                ))}
              </View>
            ) : null}

            <View style={styles.verdictRow}>
              <View style={styles.verdictTextBlock}>
                <Text style={styles.verdictTitle}>{verdict.title}</Text>
                <Text style={styles.verdictSubtitle}>{verdict.subtitle}</Text>

                {!hasProfile ? (
                  <TouchableOpacity
                    style={styles.profileNudge}
                    onPress={() => navigation.navigate('Profile')}
                    accessibilityRole="button"
                  >
                    <Text style={styles.profileNudgeText}>{t('result_profileNudge')}</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          </LinearGradient>
        </View>
      </View>

      {lowConfidence ? (
        <View style={styles.confidenceNote}>
          <Text style={styles.confidenceNoteText}>{t('result_lowConfidence')}</Text>
        </View>
      ) : null}

      {/* ================= QUICK FACTS STRIP ================= */}
      {quickFacts.length > 0 ? (
        <View style={styles.quickFactsRow}>
          {quickFacts.map((fact) => (
            <View key={fact.key} style={styles.quickFactCard}>
              <View style={[styles.quickFactDot, { backgroundColor: STATUS_COLORS[fact.status] }]} />
              <Text style={styles.quickFactValue}>
                {fact.display.text}
              </Text>
              <Text style={styles.quickFactLabel}>
                {t(fact.labelKey)}
                {fact.display.basis === 'per_100g'
                  ? t('unit_per100g')
                  : fact.display.basis === 'per_100ml'
                    ? t('result_basis_per100ml')
                    : ` (${t('unit_perServing')})`}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      {/* ================= PRIORITY HEALTH SIGNALS ================= */}
      {priorityHealthSignals.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('result_prioritySignals')}</Text>
          <View style={styles.signalsStack}>
            {priorityHealthSignals.map((signal, i) => (
              <View
                key={i}
                style={[
                  styles.signalCard,
                  signal.tone === 'good' && styles.signalCardGood,
                  signal.tone === 'danger' && styles.signalCardDanger,
                  signal.tone === 'warning' && styles.signalCardWarning,
                ]}
              >
                <View style={styles.signalHeaderRow}>
                  <Text
                    style={[
                      styles.signalTitle,
                      signal.tone === 'good' && styles.signalTitleGood,
                      signal.tone === 'danger' && styles.signalTitleDanger,
                      signal.tone === 'warning' && styles.signalTitleWarning,
                    ]}
                  >
                    {signal.tone === 'good' ? '✓ ' : signal.tone === 'danger' ? '⚠ ' : '! '}{signal.title}
                  </Text>
                  {signal.priority ? (
                    <View style={styles.signalPriorityBadge}>
                      <Text style={styles.signalPriorityText}>{signal.priority}</Text>
                    </View>
                  ) : null}
                </View>
                <Text style={styles.signalBody}>{signal.body}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* ================= WARNINGS ================= */}
      {warnings.length > 0 ? (
        <View style={styles.warningCard}>
          <Text style={styles.warningTitle}>{t('result_warnings')}</Text>
          {warnings.map((warning, i) => {
            const mapped = warningToMessage(warning);
            return (
              <Text key={i} style={styles.warningText}>⚠ {mapped ? t(mapped.key, mapped.vars) : warning}</Text>
            );
          })}
        </View>
      ) : null}

      {/* ================= WHY THIS DIFFERS FOR YOU (itemized point breakdown) ================= */}
      {hasProfile && match?.factors?.length > 0 ? (
        <View style={styles.section}>
          <View style={styles.differsHeaderRow}>
            <Text style={styles.sectionTitle}>{t('result_whyDiffers')}</Text>
            <Text style={styles.differsProfileTag}>{t('result_calibrated')}</Text>
          </View>
          <View style={styles.differsCard}>
            {match.factors.map((factor, i) => (
              <View key={i} style={[styles.differsRow, i > 0 && styles.differsRowBorder]}>
                <View
                  style={[
                    styles.differsDot,
                    { backgroundColor: factor.sentiment === 'positive' ? STATUS.good : COLORS.error },
                  ]}
                />
                <View style={styles.differsTextCol}>
                  <Text style={styles.differsCategory}>{FACTOR_CATEGORY_KEYS[factor.category] ? t(FACTOR_CATEGORY_KEYS[factor.category]) : factor.category}</Text>
                  <Text style={styles.differsText}>{t(factor.key, factor.vars)}</Text>
                </View>
                <Text
                  style={[
                    styles.differsPoints,
                    { color: factor.sentiment === 'positive' ? STATUS.good : COLORS.error },
                  ]}
                >
                  {t('result_points', { points: `${factor.points >= 0 ? '+' : ''}${factor.points}` })}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* ================= WHY THIS MATTERS (unified insights) ================= */}
      {insights.length > 0 ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{hasProfile ? t('result_whyMattersYou') : t('result_whyMatters')}</Text>
          <View style={styles.insightsCard}>
            {insights.map((item, i) => (
              <View key={i} style={[styles.insightRow, i > 0 && styles.insightRowBorder]}>
                <Text style={[styles.insightMark, { color: item.kind === 'positive' ? STATUS.good : COLORS.error }]}>
                  {item.kind === 'positive' ? '✓' : '✕'}
                </Text>
                <Text style={styles.insightText}>{item.text}</Text>
                {item.source === 'you' ? (
                  <View style={styles.insightTag}><Text style={styles.insightTagText}>{t('result_forYou')}</Text></View>
                ) : null}
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* ================= BETTER MATCHES FOR YOU ================= */}
      {showAlternatives && betterMatches.status !== 'idle' ? (
        <View style={styles.section}>
          <Text style={styles.sectionTitle}>{t('result_betterMatches')}</Text>
          {betterMatches.status === 'loading' ? (
            <Text style={styles.sectionSubtitle}>{t('result_searching')}</Text>
          ) : betterMatches.alternatives.length > 0 ? (
            <View style={styles.betterMatchesRow}>
              {betterMatches.alternatives.map((alt, i) => (
                <View key={alt.barcode || i} style={styles.betterMatchCard}>
                  {alt.imageUrl ? (
                    <Image source={{ uri: alt.imageUrl }} style={styles.betterMatchImage} resizeMode="cover" />
                  ) : (
                    <View style={[styles.betterMatchImage, styles.betterMatchImagePlaceholder]} />
                  )}
                  <View style={styles.betterMatchInfo}>
                    <Text style={styles.betterMatchName} numberOfLines={2}>{alt.name}</Text>
                    <Text style={styles.betterMatchBrand}>{alt.brand}</Text>
                    {alt.personalizedMatch?.score != null ? (
                      <Text style={styles.betterMatchFit}>{t('result_fitForYou', { score: alt.personalizedMatch.score })}</Text>
                    ) : null}
                    <View style={styles.betterMatchGradeRow}>
                      <View style={styles.betterMatchGradeBadge}>
                        <Text style={styles.betterMatchGradeText}>{t('result_grade', { grade: alt.grade })}</Text>
                      </View>
                      <TouchableOpacity
                        onPress={() =>
                          navigation.navigate('MainTabs', { screen: 'Compare', params: {
                            productName,
                            grade: analysis.nutrition_grade,
                            ingredients,
                            ourStats: {
                              energy_100g: features.energy_100g ?? null,
                              sugars_100g: features.sugars_100g ?? null,
                              saturatedFat_100g: features['saturated-fat_100g'] ?? null,
                              sodium_100g: features.sodium_100g ?? null,
                              protein_100g: features.proteins_100g ?? null,
                            },
                          } })
                        }
                        accessibilityRole="button"
                      >
                        <Text style={styles.betterMatchCompareLink}>{t('result_compare')}</Text>
                      </TouchableOpacity>
                    </View>
                  </View>
                </View>
              ))}
            </View>
          ) : (
            <Text style={styles.sectionSubtitle}>{t('result_noBetter')}</Text>
          )}
        </View>
      ) : null}

      {/* ================= FIND BETTER ALTERNATIVES ================= */}
      {showAlternatives ? (
        <View style={styles.alternativesCard}>
          <Text style={styles.alternativesTitle}>{t('result_notLoving')}</Text>
          <Text style={styles.alternativesBody}>{t('result_alternativesBody')}</Text>
          <TouchableOpacity
            style={styles.alternativesButton}
            onPress={() =>
              navigation.navigate('MainTabs', { screen: 'Compare', params: {
                productName,
                grade: analysis.nutrition_grade,
                ingredients,
                ourStats: {
                  energy_100g: features.energy_100g ?? null,
                  sugars_100g: features.sugars_100g ?? null,
                  saturatedFat_100g: features['saturated-fat_100g'] ?? null,
                  sodium_100g: features.sodium_100g ?? null,
                  protein_100g: features.proteins_100g ?? null,
                },
              } })
            }
            accessibilityRole="button"
          >
            <Text style={styles.alternativesButtonText}>{t('result_findAlternatives')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* ================= INGREDIENTS (allergens flagged inline) ================= */}
      {ingredients.length > 0 ? (
        <View style={styles.section}>
          <View style={styles.differsHeaderRow}>
            <Text style={styles.sectionTitle}>{t('result_ingredients')}</Text>
            {novaResult.group != null ? (
              <View
                style={[
                  styles.novaBadge,
                  novaResult.group === 4 ? styles.novaBadgeHeavy : novaResult.group === 3 ? styles.novaBadgeModerate : styles.novaBadgeLight,
                ]}
              >
                <Text style={styles.novaBadgeText}>{t('result_nova', { group: novaResult.group, label: t(novaResult.labelKey) })}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.sectionSubtitle}>{t(novaResult.summaryKey, novaResult.summaryVars)}</Text>
          {allergens.length > 0 ? (
            <Text style={styles.sectionSubtitle}>
              {t('result_declaredAllergens', { list: allergens.join(', ') })}
              {userAllergySet.size > 0 && allergens.some((a) => userAllergySet.has(a.toLowerCase()))
                ? t('result_allergenMatch')
                : ''}
            </Text>
          ) : null}
          <View style={styles.chipWrap}>
            {ingredients.map((ing, i) => {
              const flagged = allergens.some((a) => ing.toLowerCase().includes(a.toLowerCase()));
              const isUserAllergen = userAllergySet.size > 0 &&
                Array.from(userAllergySet).some((a) => ing.toLowerCase().includes(a));
              const ingredientType = classifyIngredient(ing);
              return (
                <View
                  key={i}
                  style={[
                    styles.ingredientChip,
                    !flagged && !isUserAllergen && ingredientType === 'whole' && styles.ingredientChipWhole,
                    !flagged && !isUserAllergen && ingredientType === 'sweetener' && styles.ingredientChipSweetener,
                    !flagged && !isUserAllergen && ingredientType === 'additive' && styles.ingredientChipAdditive,
                    flagged && styles.ingredientChipFlagged,
                    isUserAllergen && styles.ingredientChipDanger,
                  ]}
                >
                  <Text
                    style={[
                      styles.ingredientText,
                      (flagged || isUserAllergen) && styles.ingredientTextFlagged,
                    ]}
                  >
                    {ing}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* ================= NUTRITION FACTS (%DV bars, declared basis) ================= */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t('result_nutritionFacts')}</Text>
        <Text style={styles.sectionSubtitle}>
          {detectedStandard
            ? t('result_basisDv', { basis: declaredBasisLabel, standard: t(dvStandardKey) })
            : t('result_basisOnly', { basis: declaredBasisLabel })}
        </Text>
        {!detectedStandard ? (
          <Text style={styles.sectionSubtitle}>{t('result_standardUnknownNote')}</Text>
        ) : null}
        {fssaiPerServeUnavailable ? (
          <Text style={styles.sectionSubtitle}>{t('result_fssaiPerServeNote')}</Text>
        ) : null}
        {dvDisplayRows.length > 0 ? (
          <View style={styles.dvCard}>
            {dvDisplayRows.map((row) => {
              const tierColor = row.goodWhenHigh
                ? (row.tier === 'high' ? DV_TIER_COLORS.low : row.tier === 'low' ? DV_TIER_COLORS.high : DV_TIER_COLORS.moderate)
                : DV_TIER_COLORS[row.tier] || COLORS.outline;
              const barWidth = Math.max(4, Math.min(100, row.pct ?? 0));
              return (
                <View key={row.key} style={styles.dvRow}>
                  <View style={styles.dvRowHeader}>
                    <Text style={styles.dvLabel}>{t(row.labelKey)}</Text>
                    <Text style={styles.dvValue}>
                      {row.displayText}{row.pct != null ? ` (${row.pctPrefix}${row.pct}% DV)` : ''}
                    </Text>
                  </View>
                  <View style={styles.dvBarTrack}>
                    <View style={[styles.dvBarFill, { width: `${barWidth}%`, backgroundColor: tierColor }]} />
                  </View>
                </View>
              );
            })}
          </View>
        ) : (
          <Text style={styles.sectionSubtitle}>
            {!detectedStandard ? t('result_noDvUnknown') : t('result_noDvData')}
          </Text>
        )}
      </View>

      {/* ================= FULL NUTRITION PANEL (collapsible) ================= */}
      {(visibleNutrients.length > 0 || visibleVitamins.length > 0 || visibleMinerals.length > 0) ? (
        <View style={styles.section}>
          <TouchableOpacity
            style={styles.collapseHeader}
            onPress={() => setShowFullNutrition((v) => !v)}
            accessibilityRole="button"
          >
            <Text style={styles.sectionTitle}>{t('result_fullPanel')}</Text>
            <Text style={styles.collapseToggle}>{showFullNutrition ? t('common_hide') : t('common_show')}</Text>
          </TouchableOpacity>

          {showFullNutrition ? (
            <>
              {visibleNutrients.length > 0 ? (
                <>
                  <Text style={styles.nutritionBasisHeading}>
                    {declaredBasisLabel}
                  </Text>
                  <View style={styles.nutritionCard}>
                    {visibleNutrients.map((row, i) => {
                      const entry = nutrition[row.key] || {};
                      const unit = entry.unit || row.unit;
                      // Printed value in the label's declared basis, operator kept.
                      const per100 = basis.per100
                        ? perServingToPer100(entry.value, parsed.serving, basis.factor)
                        : null;
                      const per100Label = per100Basis === 'per_100ml'
                        ? t('result_basis_per100ml')
                        : t('result_basis_per100g');
                      return (
                        <View key={row.key} style={[styles.nutritionRow, i > 0 && styles.nutritionRowBorder]}>
                          <Text style={styles.nutritionLabel}>{t(row.labelKey)}</Text>
                          <View style={styles.nutritionValuesCol}>
                            <Text style={styles.nutritionValue}>
                              {formatNutritionValue(entry.value, unit, entry.comparison)}
                            </Text>
                            {per100 != null ? (
                              <Text style={styles.nutritionBasisValue}>
                                {`≈ ${comparisonMarker(entry.comparison)}${roundNutrition(per100)} ${unit} · ${per100Label}`}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                  {basis.converted && basis.per100 && basis.factor ? (
                    <Text style={styles.nutritionBasisNote}>
                      {t('result_conversionNote', {
                        per100: per100Basis === 'per_100ml' ? t('result_basis_per100ml') : t('result_basis_per100g'),
                        declared: declaredBasisLabel,
                        factor: roundNutrition(basis.factor),
                      })}
                    </Text>
                  ) : null}
                </>
              ) : null}

              {(visibleVitamins.length > 0 || visibleMinerals.length > 0) ? (
                <View style={styles.microGrid}>
                  {visibleVitamins.map(([name, display]) => (
                    <View key={name} style={styles.microCard}>
                      <Text style={styles.microLabel}>{formatMicronutrientLabel(name)}</Text>
                      <Text style={styles.microValue}>{display}</Text>
                    </View>
                  ))}
                  {visibleMinerals.map(([name, display]) => (
                    <View key={name} style={styles.microCard}>
                      <Text style={styles.microLabel}>{formatMicronutrientLabel(name)}</Text>
                      <Text style={styles.microValue}>{display}</Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </>
          ) : null}
        </View>
      ) : null}

      {/* ================= ASK NUTRIBOT ================= */}
      <ProductChat productContext={productContext} title={t('chat_askNutriBot')} />

      {/* ================= Scanned text toggle ================= */}
      {rawText ? (
        <TouchableOpacity onPress={() => setShowRaw((v) => !v)} accessibilityRole="button" style={styles.rawToggle}>
          <Text style={styles.rawToggleText}>
            {showRaw ? t('result_hideScanned') : t('result_showScanned')}
          </Text>
        </TouchableOpacity>
      ) : null}
      {showRaw && rawText ? (
        <View style={styles.textBox}>
          <Text style={styles.rawText}>{rawText}</Text>
        </View>
      ) : null}

      <TouchableOpacity style={styles.button} onPress={() => navigation.navigate('MainTabs', { screen: 'Scan' })} accessibilityRole="button">
        <Text style={styles.buttonText}>{t('result_scanAnother')}</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  nutritionValuesCol: { alignItems: 'flex-end' },
  nutritionBasisHeading: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
    marginBottom: SPACING.xs,
  },
  nutritionBasisValue: {
    fontSize: 11,
    color: COLORS.outline,
    fontFamily: FONT_FAMILIES.body,
    marginTop: 1,
  },
  nutritionBasisNote: {
    fontSize: 10,
    color: COLORS.outline,
    fontFamily: FONT_FAMILIES.body,
    marginTop: SPACING.xs,
  },
  container: {
    padding: SPACING.lg,
    paddingBottom: 100,
    gap: SPACING.md,
    maxWidth: 900,
    width: '100%',
    alignSelf: 'center',
  },
  emptyState: {
    alignItems: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.xxl,
  },
  emptyStateTitle: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  emptyStateBody: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    textAlign: 'center',
  },
  topRow: {
    flexDirection: 'row',
    gap: SPACING.md,
    alignItems: 'stretch',
  },
  image: {
    height: 200,
    borderRadius: RADIUS.lg,
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  imageDesktop: {
    width: 220,
    height: 'auto',
    flexShrink: 0,
  },

  // ---- Hero ----
  heroCard: {
    borderRadius: RADIUS.lg,
    overflow: 'hidden',
    ...SHADOWS.editorial,
  },
  heroCardDesktop: { flex: 1 },
  // flex:1 (not height:'100%') — a percentage height depends on the
  // parent having an explicit height of its own, which heroCard does
  // NOT have on mobile (it's meant to size to its content). That
  // circular "child wants 100% of parent, parent wants to size to
  // child" dependency resolved inconsistently on native, causing the
  // gradient to expand and swallow the rest of the screen below it —
  // flex:1 only grows to fill space when there's a flex parent
  // actively providing extra space (the desktop stretch row), and
  // otherwise just sizes to content, which is what we want everywhere.
  heroGradient: { padding: SPACING.lg, flex: 1 },
  productName: {
    fontSize: FONT_SIZES.xxl,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
  },
  brandText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.secondaryFixed,
    marginTop: 2,
    fontFamily: FONT_FAMILIES.body,
  },
  servingText: {
    fontSize: FONT_SIZES.xs,
    color: 'rgba(255,255,255,0.6)',
    marginTop: 4,
    fontFamily: FONT_FAMILIES.body,
    textTransform: 'capitalize',
  },
  metaRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: SPACING.xs,
    marginTop: SPACING.sm,
  },
  metaPill: {
    backgroundColor: 'rgba(255,255,255,0.1)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
  },
  metaPillGood: {
    backgroundColor: 'rgba(111,207,122,0.16)',
    borderColor: 'rgba(111,207,122,0.4)',
  },
  metaPillModerate: {
    backgroundColor: 'rgba(240,194,75,0.16)',
    borderColor: 'rgba(240,194,75,0.4)',
  },
  metaPillLow: {
    backgroundColor: 'rgba(255,138,128,0.16)',
    borderColor: 'rgba(255,138,128,0.4)',
  },
  metaPillText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.label,
  },
  metaTimestamp: {
    fontSize: FONT_SIZES.xs,
    color: 'rgba(255,255,255,0.55)',
    fontFamily: FONT_FAMILIES.body,
  },
  safetyAlert: {
    backgroundColor: 'rgba(186,26,26,0.22)',
    borderWidth: 1,
    borderColor: '#FF8A80',
    borderRadius: RADIUS.md,
    padding: SPACING.sm,
    marginTop: SPACING.md,
  },
  safetyAlertText: {
    color: '#FFDAD6',
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    lineHeight: 19,
  },
  verdictRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    marginTop: SPACING.sm,
  },
  scoreCardsRow: {
    flexDirection: 'row',
    alignItems: 'stretch',
    backgroundColor: 'rgba(255,255,255,0.06)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.14)',
    borderRadius: RADIUS.lg,
    marginTop: SPACING.md,
    padding: SPACING.md,
  },
  scoreCard: {
    flex: 1,
    alignItems: 'center',
    gap: 2,
  },
  scoreCardDivider: {
    width: 1,
    alignSelf: 'stretch',
    backgroundColor: 'rgba(255,255,255,0.14)',
    marginHorizontal: SPACING.sm,
  },
  scoreCardLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondaryFixed,
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.6,
  },
  scoreCardGrade: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
    marginTop: 4,
  },
  scoreCardNumberRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    marginTop: 2,
  },
  scoreCardNumber: {
    fontSize: 30,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
    lineHeight: 34,
  },
  scoreCardOutOf: {
    fontSize: 11,
    color: 'rgba(255,255,255,0.55)',
    fontFamily: FONT_FAMILIES.body,
    marginLeft: 2,
    marginBottom: 4,
  },
  scoreCardCaption: {
    fontSize: 10,
    color: 'rgba(255,255,255,0.55)',
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
    textAlign: 'center',
  },
  varianceRow: {
    marginTop: SPACING.sm,
  },
  varianceText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 17,
  },
  capNote: {
    marginTop: 4,
    fontSize: FONT_SIZES.xs,
    color: '#FFDAD6',
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 17,
  },
  suitabilityRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
    marginTop: SPACING.sm,
  },
  suitabilityText: {
    fontSize: 10,
    color: 'rgba(255,255,255,0.78)',
    backgroundColor: 'rgba(255,255,255,0.08)',
    borderRadius: RADIUS.full,
    paddingHorizontal: 8,
    paddingVertical: 4,
    fontFamily: FONT_FAMILIES.label,
  },
  verdictTextBlock: {
    flex: 1,
    gap: 4,
  },
  verdictTitle: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
  },
  verdictSubtitle: {
    fontSize: FONT_SIZES.sm,
    color: 'rgba(255,255,255,0.75)',
    lineHeight: 19,
    fontFamily: FONT_FAMILIES.body,
  },
  profileNudge: { marginTop: SPACING.xs },
  profileNudgeText: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.secondaryFixed,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.label,
    textDecorationLine: 'underline',
  },

  confidenceNote: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    padding: SPACING.sm,
  },
  confidenceNoteText: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 17,
  },

  // ---- Quick facts ----
  quickFactsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  quickFactCard: {
    flex: 1,
    minWidth: 100,
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    padding: SPACING.sm,
    alignItems: 'center',
    gap: 2,
    ...SHADOWS.subtle,
  },
  quickFactDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginBottom: 2,
  },
  quickFactValue: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  quickFactLabel: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.label,
    fontWeight: '600',
    textAlign: 'center',
  },

  // ---- Priority Health Signals ----
  signalsStack: {
    gap: SPACING.sm,
  },
  signalCard: {
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    backgroundColor: COLORS.surfaceContainerLow,
    padding: SPACING.md,
    gap: 6,
  },
  signalCardGood: {
    backgroundColor: 'rgba(46,125,50,0.06)',
    borderColor: 'rgba(46,125,50,0.3)',
  },
  signalCardDanger: {
    backgroundColor: COLORS.errorContainer,
    borderColor: COLORS.error,
  },
  signalCardWarning: {
    backgroundColor: 'rgba(176,137,0,0.08)',
    borderColor: 'rgba(176,137,0,0.35)',
  },
  signalHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  signalTitle: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
    flex: 1,
  },
  signalTitleGood: { color: STATUS.good },
  signalTitleDanger: { color: COLORS.onErrorContainer },
  signalTitleWarning: { color: VIBRANT.goldDark },
  signalPriorityBadge: {
    backgroundColor: COLORS.error,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
  },
  signalPriorityText: {
    fontSize: 9,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.5,
  },
  signalBody: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 19,
    fontFamily: FONT_FAMILIES.body,
  },

  // ---- Warnings ----
  warningCard: {
    backgroundColor: COLORS.errorContainer,
    borderWidth: 1,
    borderColor: COLORS.error,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    gap: SPACING.xs,
  },
  warningTitle: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    color: COLORS.onErrorContainer,
    fontFamily: FONT_FAMILIES.label,
    marginBottom: 2,
  },
  warningText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.onErrorContainer,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },

  // ---- Sections ----
  section: { gap: SPACING.xs },
  sectionTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  sectionSubtitle: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    marginBottom: SPACING.xs,
  },

  // ---- Insights ----
  insightsCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
  },
  insightRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    paddingVertical: 10,
  },
  insightRowBorder: {
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
  },
  insightMark: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    width: 16,
  },
  insightText: {
    flex: 1,
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },
  insightTag: {
    backgroundColor: COLORS.surfaceContainer,
    borderRadius: RADIUS.full,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  insightTagText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },

  // ---- Why This Differs For You (itemized breakdown) ----
  differsHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  differsProfileTag: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
    textTransform: 'uppercase',
    letterSpacing: 0.4,
  },
  differsCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.xs,
  },
  differsRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    paddingVertical: 10,
  },
  differsRowBorder: {
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
  },
  differsDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 6,
  },
  differsTextCol: {
    flex: 1,
  },
  differsCategory: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.label,
    textTransform: 'uppercase',
    letterSpacing: 0.3,
    marginBottom: 2,
  },
  differsText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    lineHeight: 19,
    fontFamily: FONT_FAMILIES.body,
  },
  differsPoints: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.label,
    minWidth: 52,
    textAlign: 'right',
  },

  // ---- Better Matches For You ----
  betterMatchesRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.md,
  },
  betterMatchCard: {
    flex: 1,
    minWidth: 220,
    flexDirection: 'row',
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    overflow: 'hidden',
    ...SHADOWS.subtle,
  },
  betterMatchImage: {
    width: 80,
    height: 80,
    backgroundColor: COLORS.surfaceContainer,
  },
  betterMatchImagePlaceholder: {
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  betterMatchInfo: {
    flex: 1,
    padding: SPACING.sm,
    gap: 4,
    justifyContent: 'center',
  },
  betterMatchName: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  betterMatchBrand: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  betterMatchFit: {
    fontSize: 10,
    fontWeight: '700',
    color: STATUS.good,
    fontFamily: FONT_FAMILIES.label,
    marginTop: 2,
  },
  betterMatchGradeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: 4,
  },
  betterMatchGradeBadge: {
    backgroundColor: VIBRANT.sageLight,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
  },
  betterMatchGradeText: {
    fontSize: 10,
    fontWeight: '800',
    color: STATUS.good,
    fontFamily: FONT_FAMILIES.label,
  },
  betterMatchCompareLink: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },

  // ---- Find Better Alternatives ----
  alternativesCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    alignItems: 'center',
    gap: SPACING.xs,
    ...SHADOWS.subtle,
  },
  alternativesTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  alternativesBody: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.body,
    marginBottom: SPACING.xs,
  },
  alternativesButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.xl,
    paddingVertical: 12,
    ...SHADOWS.subtle,
  },
  alternativesButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.3,
  },

  // ---- Ingredients ----
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  ingredientChip: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: 8,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  ingredientChipFlagged: {
    backgroundColor: VIBRANT.goldLight,
    borderColor: VIBRANT.goldDark,
  },
  ingredientChipDanger: {
    backgroundColor: COLORS.errorContainer,
    borderColor: COLORS.error,
  },
  ingredientChipWhole: {
    backgroundColor: 'rgba(46,125,50,0.08)',
    borderColor: 'rgba(46,125,50,0.3)',
  },
  ingredientChipSweetener: {
    backgroundColor: 'rgba(176,137,0,0.08)',
    borderColor: 'rgba(176,137,0,0.3)',
  },
  ingredientChipAdditive: {
    backgroundColor: COLORS.surfaceContainer,
    borderColor: COLORS.outline,
  },
  novaBadge: {
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
    borderWidth: 1,
  },
  novaBadgeLight: {
    backgroundColor: VIBRANT.sageLight,
    borderColor: STATUS.good,
  },
  novaBadgeModerate: {
    backgroundColor: VIBRANT.goldLight,
    borderColor: STATUS.moderate,
  },
  novaBadgeHeavy: {
    backgroundColor: COLORS.errorContainer,
    borderColor: COLORS.error,
  },
  novaBadgeText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  ingredientText: {
    color: COLORS.text,
    fontSize: FONT_SIZES.xs,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.label,
  },
  ingredientTextFlagged: {
    color: COLORS.onErrorContainer,
  },

  // ---- Full nutrition (collapsible) ----
  collapseHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  collapseToggle: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },
  nutritionCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    marginTop: SPACING.sm,
  },
  nutritionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
  },
  nutritionRowBorder: {
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
  },
  // ---- %DV bars ----
  dvCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    gap: SPACING.md,
  },
  dvRow: {
    gap: 6,
  },
  dvRowHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  dvLabel: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '600',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  dvValue: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  dvBarTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.surfaceContainer,
    overflow: 'hidden',
  },
  dvBarFill: {
    height: '100%',
    borderRadius: 3,
  },
  nutritionLabel: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  nutritionValue: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  microGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
  },
  microCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    minWidth: 130,
  },
  microLabel: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.label,
    fontWeight: '600',
  },
  microValue: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
  },

  // ---- Raw text ----
  rawToggle: { alignSelf: 'flex-start' },
  rawToggleText: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },
  textBox: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    padding: SPACING.md,
  },
  rawText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    lineHeight: 22,
    fontFamily: FONT_FAMILIES.body,
  },

  // ---- Button ----
  button: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    maxWidth: 500,
    width: '100%',
    alignSelf: 'center',
    ...SHADOWS.subtle,
  },
  buttonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
