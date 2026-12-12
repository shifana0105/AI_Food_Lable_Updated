import { useState, useEffect, useMemo } from 'react';
import { View, Text, StyleSheet, ScrollView, Image, TouchableOpacity, useWindowDimensions, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';

import { getProfile, findAlternatives } from '../services/api';
import { computePersonalizedMatch, personalizeAlternative, hasDietConflict, FACTOR_CATEGORY_LABELS } from '../utils/personalization';
import { classifyNovaGroup, classifyIngredient } from '../utils/novaClassifier';
import { percentDV, dvTier } from '../utils/dailyValues';
import {
  formatNutritionValue,
  perServingToPer100,
  roundNutrition,
  servingSizeInGrams,
  isAlreadyPer100,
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

const DV_ROWS = [
  { key: 'fiber', labelKey: 'nutrient_dietary_fibre', unit: 'g', featureKey: 'fiber_100g', goodWhenHigh: true },
  { key: 'sodium', labelKey: 'nutrient_sodium', unit: 'mg', featureKey: 'sodium_100g', toMg: true },
  { key: 'addedSugar', labelKey: 'nutrient_free_sugars', unit: 'g', featureKey: 'sugars_100g' },
  { key: 'saturatedFat', labelKey: 'nutrient_saturated_fat', unit: 'g', featureKey: 'saturated-fat_100g' },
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

function generalVerdict(score) {
  if (score == null) return "We couldn't fully evaluate this label. Try a clearer photo.";
  if (score >= 80) return 'Excellent nutritional profile.';
  if (score >= 65) return 'Good choice — fits well into a balanced diet.';
  if (score >= 50) return 'Moderately healthy. Best enjoyed in moderation.';
  if (score >= 35) return 'Not an ideal everyday choice.';
  return 'Highly processed. Best treated as an occasional treat.';
}

// Builds the single headline verdict shown at the very top — the one
// sentence that answers "should I eat this", so the user never has to
// piece it together themselves from raw numbers.
function buildVerdict({ hasProfile, match, generalScore }) {
  if (hasProfile && match) {
    if (match.unsafe) {
      return {
        title: 'Best avoided',
        subtitle: match.negatives[0] || 'This conflicts with your health profile.',
        tone: 'danger',
      };
    }
    const bySeverityNegative = match.negatives[0];
    const titles = {
      'Excellent Match': 'Great fit for you',
      'Good Match': 'Good fit for you',
      'Fair Match': 'OK in moderation',
      'Poor Match': 'Not a great fit for you',
      'Not Recommended': 'Best avoided for you',
    };
    return {
      title: titles[match.level] || match.level,
      subtitle: bySeverityNegative || match.positives[0] || generalVerdict(generalScore),
      tone: match.score >= 65 ? 'good' : match.score >= 45 ? 'moderate' : 'danger',
    };
  }
  return {
    title:
      generalScore == null ? 'Not enough data' :
      generalScore >= 80 ? 'Excellent choice' :
      generalScore >= 65 ? 'Good choice' :
      generalScore >= 50 ? 'Fine in moderation' :
      generalScore >= 35 ? 'Not ideal' : 'Best avoided',
    subtitle: generalVerdict(generalScore),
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

  const productName = parsed.product_name || parsed.brand || "Unidentified Product";
  const brand = parsed.brand || '';

  const nutrition = parsed.nutrition || {};
  const ingredients = parsed.ingredients || [];
  const allergens = parsed.allergens || [];
  const vitamins = parsed.vitamins || {};
  const minerals = parsed.minerals || {};

  const warnings = analysis?.warnings ?? [];
  const visibleNutrients = NUTRIENT_ROWS.filter((row) => nutrition[row.key]?.value != null);

  // The printed values are normally per serving; the panel says which
  // basis it is showing and only adds a per-100 g column when a gram
  // serving size makes that conversion reliable.
  const per100IsSource = isAlreadyPer100(parsed.serving);
  const servingGrams = servingSizeInGrams(parsed.serving);
  const showPer100Column = !per100IsSource && servingGrams != null;
  const servingLabel = parsed.serving?.size
    ? `${parsed.serving.size}${parsed.serving.unit || 'g'}`
    : null;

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
    () => buildVerdict({ hasProfile, match, generalScore: analysis.general_score }),
    [hasProfile, match, analysis.general_score]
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
      match.negatives.forEach((t) => add(t, 'negative', 'you'));
      match.positives.forEach((t) => add(t, 'positive', 'you'));
    }
    (analysis.negative_reasons || []).forEach((t) => add(t, 'negative', 'general'));
    (analysis.positive_reasons || []).forEach((t) => add(t, 'positive', 'general'));
    return items.slice(0, 8);
  }, [match, analysis]);

  // Scopes NutriBot to this exact scan — grounded in the same real data
  // shown on this page, so it can't hallucinate different numbers.
  const productContext = useMemo(() => ({
    name: productName,
    brand,
    generalScore: analysis.general_score ?? null,
    grade: analysis.nutrition_grade ?? null,
    personalScore: match && !match.unsafe ? match.score : null,
    matchLevel: match?.level ?? null,
    matchReasons: [...(match?.negatives || []), ...(match?.positives || [])].slice(0, 10),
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

  const quickFacts = QUICK_FACTS.map((fact) => {
    const featureVal = features[fact.featureKey];
    if (typeof featureVal !== 'number') return null;
    const status = fact.status(featureVal);
    const servingEntry = nutrition[fact.nutritionKey];
    const display = servingEntry?.value != null
      ? { value: servingEntry.value, unit: servingEntry.unit, basis: 'serving' }
      : { value: featureVal, unit: fact.nutritionKey === 'energy' ? 'kcal' : 'g', basis: '100g' };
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
    const declaredAllergens = allergens || [];
    const userAllergies = profile?.allergies || [];
    const hasAllergyConflict = match?.unsafe && userAllergies.length > 0;

    if (userAllergies.length > 0) {
      if (hasAllergyConflict) {
        signals.push({
          tone: 'danger',
          title: 'Allergen Conflict Detected',
          body: match.negatives.find((n) => n.toLowerCase().includes('allergy')) || 'This product conflicts with a declared allergy.',
        });
      } else {
        signals.push({
          tone: 'good',
          title: 'Allergen Screen Clear',
          body: declaredAllergens.length > 0
            ? `No cross-contamination identified with your declared allergies (${userAllergies.join(', ')}).`
            : `No allergens declared on this label, and none identified against your profile (${userAllergies.join(', ')}).`,
        });
      }
    }

    // Highest-impact negative factor with a real per-100g / per-serving
    // number attached, shown as a specific clinical-style finding.
    const topNegative = match?.factors?.find((f) => f.sentiment === 'negative' && f.category !== 'allergy');
    if (topNegative) {
      const isSodium = /sodium/i.test(topNegative.text);
      const isSugar = /sugar/i.test(topNegative.text) && !/sugar-free|low sugar/i.test(topNegative.text);
      const isSatFat = /saturated fat/i.test(topNegative.text);
      let dvInfo = null;
      if (isSodium && typeof features.sodium_100g === 'number') {
        const mg = Math.round(features.sodium_100g * 1000);
        const perServing = parsed.serving?.size ? Math.round((mg * parsed.serving.size) / 100) : null;
        // AHA guidance: general upper limit is 2,300mg/day, but for
        // anyone managing blood pressure or heart disease specifically,
        // AHA's ideal limit tightens to 1,500mg/day — using that
        // stricter reference here is what makes this a genuinely
        // *personalized* threshold rather than the same generic %DV
        // shown on the Nutrition Facts panel below.
        const hasBpCondition = (profile?.diseases || []).some((d) => d === 'Blood Pressure' || d === 'Heart Disease');
        const sodiumReference = hasBpCondition ? 1500 : 2300;
        const pct = Math.round((mg / sodiumReference) * 100);
        dvInfo = `Measured ${mg}mg/100g${perServing != null ? ` (${perServing}mg/serving)` : ''} — ${pct}% of your ${hasBpCondition ? 'personalized (1,500mg)' : 'daily (2,300mg)'} sodium threshold in a single 100g portion.`;
      } else if (isSugar && typeof features.sugars_100g === 'number') {
        const pct = percentDV(features.sugars_100g, 'addedSugar');
        dvInfo = `Measured ${features.sugars_100g}g/100g — ${pct}% of the daily free-sugar reference intake.`;
      } else if (isSatFat && typeof features['saturated-fat_100g'] === 'number') {
        const pct = percentDV(features['saturated-fat_100g'], 'saturatedFat');
        dvInfo = `Measured ${features['saturated-fat_100g']}g/100g — ${pct}% of the daily saturated fat limit.`;
      }
      signals.push({
        tone: 'warning',
        title: `${topNegative.text.split('—')[0].trim()}`,
        body: dvInfo || topNegative.text,
        priority: Math.abs(topNegative.points) >= 15 ? 'High Priority' : null,
      });
    }

    return signals;
  }, [allergens, profile, match, features, parsed.serving]);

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
                {t('result_serving')}: {parsed.serving.size}{parsed.serving.unit || 'g'} · {(parsed.serving.type || 'per_serving').replace(/_/g, ' ')}
              </Text>
            ) : null}

            <View style={styles.metaRow}>
              {typeof ocrConfidence === 'number' ? (
                <View style={[styles.metaPill, ocrConfidence >= 0.85 ? styles.metaPillGood : ocrConfidence >= 0.6 ? styles.metaPillModerate : styles.metaPillLow]}>
                  <Text style={styles.metaPillText}>{Math.round(ocrConfidence * 100)}% OCR Confidence</Text>
                </View>
              ) : null}
              {novaResult.group != null ? (
                <View style={styles.metaPill}>
                  <Text style={styles.metaPillText}>NOVA {novaResult.group} · {novaResult.label}</Text>
                </View>
              ) : null}
              <Text style={styles.metaTimestamp}>Scanned today, {scanTimeLabel}</Text>
            </View>

            {match?.unsafe ? (
              <View style={styles.safetyAlert}>
                <Text style={styles.safetyAlertText}>
                  ⚠ {match.negatives[0] || 'This conflicts with your health profile.'}
                </Text>
              </View>
            ) : null}

            <View style={styles.scoreCardsRow}>
              <View style={styles.scoreCard}>
                <Text style={styles.scoreCardLabel}>STANDARD NUTRI</Text>
                <Text style={styles.scoreCardGrade}>Grade {(analysis.nutrition_grade || '?').toUpperCase()}</Text>
                <View style={styles.scoreCardNumberRow}>
                  <Text style={styles.scoreCardNumber}>{analysis.general_score ?? '—'}</Text>
                  <Text style={styles.scoreCardOutOf}>/100</Text>
                </View>
                <Text style={styles.scoreCardCaption}>Objective composition</Text>
              </View>

              <View style={styles.scoreCardDivider} />

              <View style={styles.scoreCard}>
                <Text style={styles.scoreCardLabel}>PERSONAL FIT</Text>
                <Text
                  style={[
                    styles.scoreCardGrade,
                    { color: match?.unsafe ? '#FF8A80' : verdict.tone === 'good' ? '#8FE39A' : verdict.tone === 'moderate' ? '#F0C24B' : verdict.tone === 'danger' ? '#FF8A80' : COLORS.white },
                  ]}
                >
                  {hasProfile ? (match?.unsafe ? 'Unsafe' : match?.level?.replace(' Match', '') || '—') : 'Set up profile'}
                </Text>
                <View style={styles.scoreCardNumberRow}>
                  <Text style={styles.scoreCardNumber}>
                    {hasProfile ? (match?.unsafe ? '!' : match?.score ?? '—') : '—'}
                  </Text>
                  {hasProfile && !match?.unsafe ? <Text style={styles.scoreCardOutOf}>/100</Text> : null}
                </View>
                <Text style={styles.scoreCardCaption}>{hasProfile ? 'Calibrated for you' : 'Personalize your score'}</Text>
              </View>
            </View>

            {hasProfile && match && !match.unsafe && typeof analysis.general_score === 'number' && match.score !== analysis.general_score ? (
              <View style={styles.varianceRow}>
                <Text style={[styles.varianceText, { color: match.score >= analysis.general_score ? '#8FE39A' : '#FF8A80' }]}>
                  {match.score >= analysis.general_score ? '↑' : '↓'} {Math.abs(match.score - analysis.general_score)} pt variance from your profile
                  {match.factors?.[0] ? ` — ${match.factors[0].text}` : ''}
                </Text>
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
                    <Text style={styles.profileNudgeText}>Set up your health profile for a personalized score ›</Text>
                  </TouchableOpacity>
                ) : null}
              </View>
            </View>
          </LinearGradient>
        </View>
      </View>

      {lowConfidence ? (
        <View style={styles.confidenceNote}>
          <Text style={styles.confidenceNoteText}>
            This scan had lower text-recognition confidence — double-check key values against the package, or rescan with better lighting.
          </Text>
        </View>
      ) : null}

      {/* ================= QUICK FACTS STRIP ================= */}
      {quickFacts.length > 0 ? (
        <View style={styles.quickFactsRow}>
          {quickFacts.map((fact) => (
            <View key={fact.key} style={styles.quickFactCard}>
              <View style={[styles.quickFactDot, { backgroundColor: STATUS_COLORS[fact.status] }]} />
              <Text style={styles.quickFactValue}>
                {fact.display.value}{fact.display.unit}
              </Text>
              <Text style={styles.quickFactLabel}>
                {t(fact.labelKey)}
                {fact.display.basis === '100g' ? t('unit_per100g') : ` (${t('unit_perServing')})`}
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
          {warnings.map((warning, i) => (
            <Text key={i} style={styles.warningText}>⚠ {warning}</Text>
          ))}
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
                  <Text style={styles.differsCategory}>{FACTOR_CATEGORY_LABELS[factor.category] || factor.category}</Text>
                  <Text style={styles.differsText}>{factor.text}</Text>
                </View>
                <Text
                  style={[
                    styles.differsPoints,
                    { color: factor.sentiment === 'positive' ? STATUS.good : COLORS.error },
                  ]}
                >
                  {factor.points >= 0 ? '+' : ''}{factor.points} pts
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
                  <View style={styles.insightTag}><Text style={styles.insightTagText}>for you</Text></View>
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
                <Text style={styles.novaBadgeText}>NOVA {novaResult.group} · {novaResult.label}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.sectionSubtitle}>{novaResult.summary}</Text>
          {allergens.length > 0 ? (
            <Text style={styles.sectionSubtitle}>
              Declared allergens: {allergens.join(', ')}
              {userAllergySet.size > 0 && allergens.some((a) => userAllergySet.has(a.toLowerCase()))
                ? ' — matches your allergy profile'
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

      {/* ================= NUTRITION FACTS (%DV bars, per 100g) ================= */}
      <View style={styles.section}>
        <Text style={styles.sectionTitle}>{t('result_nutritionFacts')}</Text>
        <Text style={styles.sectionSubtitle}>{t('result_per100gDV')}</Text>
        <View style={styles.dvCard}>
          {DV_ROWS.map((row) => {
            const raw = features[row.featureKey];
            if (typeof raw !== 'number') return null;
            const displayValue = row.toMg ? Math.round(raw * 1000) : raw;
            const pct = row.key === 'sodium'
              ? percentDV(displayValue, 'sodium')
              : percentDV(raw, row.key === 'addedSugar' ? 'addedSugar' : row.key);
            const tier = dvTier(pct);
            // For "good when high" nutrients like fiber, a high %DV is
            // GOOD (green), not a warning — invert the color mapping.
            const tierColor = row.goodWhenHigh
              ? (tier === 'high' ? DV_TIER_COLORS.low : tier === 'low' ? DV_TIER_COLORS.high : DV_TIER_COLORS.moderate)
              : DV_TIER_COLORS[tier] || COLORS.outline;
            const barWidth = Math.max(4, Math.min(100, pct ?? 0));
            return (
              <View key={row.key} style={styles.dvRow}>
                <View style={styles.dvRowHeader}>
                  <Text style={styles.dvLabel}>{t(row.labelKey)}</Text>
                  <Text style={styles.dvValue}>
                    {displayValue}{row.unit} {pct != null ? `(${pct}% DV)` : ''}
                  </Text>
                </View>
                <View style={styles.dvBarTrack}>
                  <View style={[styles.dvBarFill, { width: `${barWidth}%`, backgroundColor: tierColor }]} />
                </View>
              </View>
            );
          })}
        </View>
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
                    {per100IsSource
                      ? t('result_per100g')
                      : servingLabel
                        ? t('result_perServing', { size: servingLabel })
                        : t('result_serving')}
                  </Text>
                  <View style={styles.nutritionCard}>
                    {visibleNutrients.map((row, i) => {
                      const entry = nutrition[row.key] || {};
                      const unit = entry.unit || row.unit;
                      // Printed (usually per-serving) value, operator kept.
                      const per100 = perServingToPer100(entry.value, parsed.serving);
                      return (
                        <View key={row.key} style={[styles.nutritionRow, i > 0 && styles.nutritionRowBorder]}>
                          <Text style={styles.nutritionLabel}>{t(row.labelKey)}</Text>
                          <View style={styles.nutritionValuesCol}>
                            <Text style={styles.nutritionValue}>
                              {formatNutritionValue(entry.value, unit, entry.comparison)}
                            </Text>
                            {per100 != null ? (
                              <Text style={styles.nutritionBasisValue}>
                                {entry.comparison ? '≈ ' : ''}
                                {roundNutrition(per100)} {unit}{t('unit_per100g')}
                              </Text>
                            ) : null}
                          </View>
                        </View>
                      );
                    })}
                  </View>
                  {showPer100Column ? (
                    <Text style={styles.nutritionBasisNote}>
                      {t('result_per100g')}{' = '}{'× 100 ÷ '}{servingGrams}{' g'}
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
      <ProductChat productContext={productContext} />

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
