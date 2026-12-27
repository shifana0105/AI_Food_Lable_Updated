import { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  Image,
  Platform,
  Animated,
} from 'react-native';
import Chip from '../components/Chip';
import { useI18n } from '../i18n';
import { saveProfile, setOnboardingComplete } from '../services/api';
import { useAuth } from '../context/AuthContext';
import {
  classifyDiabetes,
  classifyBloodPressure,
  classifyCholesterol,
  classifyBMI,
  bmiToSeverity,
  resolveSeverity,
} from '../utils/clinicalThresholds';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, VIBRANT, STATUS } from '../constants/theme';

const GOAL_OPTIONS = [
  {
    value: 'Weight Loss',
    labelKey: 'goal_weightLoss',
    descKey: 'onb_goalWeightLossDesc',
    photoId: 5103671,
  },
  {
    value: 'Muscle Gain',
    labelKey: 'goal_muscleGain',
    descKey: 'onb_goalMuscleGainDesc',
    photoId: 4162451,
  },
  {
    value: 'Maintain Weight',
    labelKey: 'goal_maintain',
    descKey: 'onb_goalMaintainDesc',
    photoId: 34227771,
  },
  {
    value: 'General Health',
    labelKey: 'goal_general',
    descKey: 'onb_goalGeneralDesc',
    photoId: 1640777,
  },
];

// Diet preferences a user might follow. Halal/Kosher (religious dietary
// law), Pescatarian, Keto, and Paleo were added alongside the original
// five so the app can check ingredients against far more real-world diets.
const DIET_PREFS = [
  { value: 'Vegetarian', labelKey: 'diet_vegetarian', subtitleKey: 'onb_dietVegetarian', photoId: 1640770 },
  { value: 'Vegan', labelKey: 'diet_vegan', subtitleKey: 'onb_dietVegan', photoId: 6740849 },
  { value: 'Jain', labelKey: 'diet_jain', subtitleKey: 'onb_dietJain', photoId: 6120238 },
  { value: 'Eggetarian', labelKey: 'diet_eggetarian', subtitleKey: 'onb_dietEggetarian', photoId: 15402095 },
  { value: 'Non-Vegetarian', labelKey: 'diet_nonveg', subtitleKey: 'onb_dietNonVeg', photoId: 4109507 },
  { value: 'Pescatarian', labelKey: 'diet_pescatarian', subtitleKey: 'onb_dietPescatarian', photoId: 6605207 },
  { value: 'Halal', labelKey: 'diet_halal', subtitleKey: 'onb_dietHalal', photoId: 106343 },
  { value: 'Kosher', labelKey: 'diet_kosher', subtitleKey: 'onb_dietKosher', photoId: 5928 },
  { value: 'Keto', labelKey: 'diet_keto', subtitleKey: 'onb_dietKeto', photoId: 4109537 },
  { value: 'Paleo', labelKey: 'diet_paleo', subtitleKey: 'onb_dietPaleo', photoId: 106343 },
];

// FDA's 9 major food allergens (FALCPA 2004 + sesame added by the
// FASTER Act, effective Jan 1 2023): milk, eggs, fish, crustacean
// shellfish, tree nuts, peanuts, wheat, soybeans, sesame.
const ALLERGEN_OPTIONS = [
  { value: 'Peanuts', labelKey: 'allergy_peanuts', subtitleKey: 'onb_allergyPeanuts', photoId: 7717463 },
  { value: 'Tree Nuts', labelKey: 'allergy_treeNuts', subtitleKey: 'onb_allergyTreeNuts', photoId: 32107065 },
  { value: 'Dairy', labelKey: 'allergy_dairy', subtitleKey: 'onb_allergyDairy', photoId: 4324320 },
  { value: 'Gluten', labelKey: 'allergy_gluten', subtitleKey: 'onb_allergyGluten', photoId: 326082 },
  { value: 'Soy', labelKey: 'allergy_soy', subtitleKey: 'onb_allergySoy', photoId: 4518599 },
  { value: 'Shellfish', labelKey: 'allergy_shellfish', subtitleKey: 'onb_allergyShellfish', photoId: 20811001 },
  { value: 'Eggs', labelKey: 'allergy_eggs', subtitleKey: 'onb_allergyEggs', photoId: 4110234 },
  { value: 'Fish', labelKey: 'allergy_fish', subtitleKey: 'onb_allergyFish', photoId: 14062142 },
  { value: 'Sesame', labelKey: 'allergy_sesame', subtitleKey: 'onb_allergySesame', photoId: 8951049 },
];

const NO_ALLERGIES_SENTINEL = 'None';

// Grouped by physiological system — a clinician's intake form reads
// this way (metabolic, cardiovascular, renal...) rather than as one
// flat list, and it gives each condition a system-appropriate accent
// color so a returning user can scan the list visually, not just read it.
const CONDITION_CATEGORIES = [
  { key: 'metabolic', labelKey: 'onb_catMetabolic', accent: VIBRANT.gold, mark: 'M' },
  { key: 'cardiovascular', labelKey: 'onb_catCardio', accent: VIBRANT.berry, mark: 'C' },
  { key: 'renal', labelKey: 'onb_catRenal', accent: VIBRANT.teal, mark: 'R' },
  { key: 'endocrine', labelKey: 'onb_catEndocrine', accent: VIBRANT.plum, mark: 'E' },
  { key: 'digestive', labelKey: 'onb_catDigestive', accent: VIBRANT.sage, mark: 'D' },
];

// Each health condition captures a real clinical SEVERITY, not just a
// yes/no — mirroring how a doctor actually assesses these conditions.
// Where a well-known lab number exists (HbA1c, blood pressure,
// cholesterol) the user can optionally enter it and the app classifies
// severity itself using standard ADA/AHA/NCEP reference ranges (see
// clinicalThresholds.js). If they don't know the number, they can
// self-report a severity instead. Obesity is intentionally NOT a
// selectable condition here — it's derived automatically from BMI
// (already computed from age/height/weight), which is both more
// accurate than self-report and one less question to ask.
const CONDITION_DEFS = [
  { key: 'Diabetes', labelKey: 'cond_diabetes', detail: 'diabetes', category: 'metabolic' },
  { key: 'High Cholesterol', labelKey: 'cond_cholesterol', detail: 'cholesterol', category: 'metabolic' },
  { key: 'Blood Pressure', labelKey: 'cond_bp', detail: 'bloodPressure', category: 'cardiovascular' },
  { key: 'Heart Disease', labelKey: 'cond_heart', detail: 'severityOnly', helpKey: 'onb_helpHeart', category: 'cardiovascular' },
  { key: 'Kidney Disease', labelKey: 'cond_kidney', detail: 'kidneyStage', category: 'renal' },
  { key: 'Thyroid', labelKey: 'cond_thyroid', detail: 'thyroidType', category: 'endocrine' },
  { key: 'IBS', labelKey: 'cond_ibs', detail: 'severityOnly', helpKey: 'onb_helpIbs', category: 'digestive' },
  { key: 'Lactose Intolerance', labelKey: 'cond_lactose', detail: 'none', category: 'digestive' },
];

const SEVERITY_TIERS = ['mild', 'moderate', 'severe'];
const SEVERITY_LABELS = { mild: 'severity_mild', moderate: 'severity_moderate', severe: 'severity_severe' };
// Reuses the app-wide semantic status colors instead of a separate
// hand-coded copy — mild/moderate/severe maps naturally onto the same
// good/moderate/high tiering used everywhere else in the app.
const SEVERITY_TIER_COLORS = { mild: STATUS.good, moderate: STATUS.moderate, severe: STATUS.high };

const STEP_LABELS = ['onb_stepBasic', 'onb_stepGoal', 'onb_stepDiet', 'onb_stepAllergies', 'onb_stepConditions', 'onb_stepReview'];

function pexelsUrl(id, width = 800) {
  return `https://images.pexels.com/photos/${id}/pexels-photo-${id}.jpeg?auto=compress&cs=tinysrgb&w=${width}`;
}

function toggle(list, value) {
  return list.includes(value) ? list.filter((item) => item !== value) : [...list, value];
}

/** Selecting "No known allergies" clears any specific selections (and
 * vice versa) — the two are mutually exclusive, since "no allergies"
 * and "peanut allergy" can't both be true at once. */
function toggleAllergy(current, value) {
  if (value === NO_ALLERGIES_SENTINEL) {
    return current.includes(NO_ALLERGIES_SENTINEL) ? [] : [NO_ALLERGIES_SENTINEL];
  }
  return toggle(current.filter((a) => a !== NO_ALLERGIES_SENTINEL), value);
}

/** Splits a free-text "other allergies" field into clean, de-duplicated
 * entries, so a user typing "shellfish, celery,  mustard" ends up with
 * three separate allergy entries rather than one long string. */
function parseCustomAllergies(text) {
  return Array.from(
    new Set(
      text
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    )
  );
}

// Small local pill-select used inside condition detail panels.
function InlinePills({ options, selected, onSelect }) {
  return (
    <View style={styles.inlinePillRow}>
      {options.map((opt) => {
        const isSelected = selected === opt.value;
        return (
          <TouchableOpacity
            key={opt.value}
            onPress={() => onSelect(opt.value)}
            style={[styles.inlinePill, isSelected && styles.inlinePillSelected]}
            accessibilityRole="button"
          >
            <Text style={[styles.inlinePillText, isSelected && styles.inlinePillTextSelected]}>{opt.label}</Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

// The visual centerpiece of the health conditions step: turns a
// computed or self-reported severity into a real clinical-style
// readout — a three-band gauge with the active tier marked, rather
// than a plain sentence. This is where the app's actual intelligence
// (turning a lab number into a severity tier via real ADA/AHA/NCEP
// thresholds) becomes visible instead of invisible.
function SeverityGauge({ tier, sourceLabel }) {
  const { t } = useI18n();
  const activeIndex = SEVERITY_TIERS.indexOf(tier);
  return (
    <View style={styles.gauge}>
      <View style={styles.gaugeTrack}>
        {SEVERITY_TIERS.map((t, i) => (
          <View
            key={t}
            style={[
              styles.gaugeSegment,
              i === 0 && styles.gaugeSegmentFirst,
              i === SEVERITY_TIERS.length - 1 && styles.gaugeSegmentLast,
              i <= activeIndex && { backgroundColor: SEVERITY_TIER_COLORS[tier] },
            ]}
          />
        ))}
        {activeIndex >= 0 ? (
          <View
            style={[
              styles.gaugeMarker,
              { left: `${(activeIndex / (SEVERITY_TIERS.length - 1)) * 100}%`, borderColor: SEVERITY_TIER_COLORS[tier] },
            ]}
          />
        ) : null}
      </View>
      <View style={styles.gaugeLabelRow}>
        {SEVERITY_TIERS.map((t) => (
          <Text key={t} style={[styles.gaugeLabel, t === tier && { color: SEVERITY_TIER_COLORS[t], fontWeight: '800' }]}>
            {t(SEVERITY_LABELS[t])}
          </Text>
        ))}
      </View>
      {sourceLabel ? <Text style={styles.gaugeSource}>{sourceLabel}</Text> : null}
    </View>
  );
}

export default function OnboardingScreen({ onComplete }) {
  const { t } = useI18n();
  const { user } = useAuth();
  const [step, setStep] = useState(1);
  const [goal, setGoal] = useState('General Health');
  const [dietaryPreference, setDietaryPreference] = useState('');
  const [allergies, setAllergies] = useState([]);
  const [customAllergyText, setCustomAllergyText] = useState('');
  const [conditions, setConditions] = useState([]);
  const [conditionDetails, setConditionDetails] = useState({});
  const [lifeStage, setLifeStage] = useState('none');
  const [age, setAge] = useState('25');
  const [height, setHeight] = useState('170');
  const [weight, setWeight] = useState('70');
  const [gender, setGender] = useState('Other');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;
  const progressAnim = useRef(new Animated.Value(0)).current;

  const shouldUseNativeDriver = Platform.OS !== 'web';
  const totalSteps = 6;

  // Merges predefined selections with free-text "other" allergies, and
  // drops the "None" sentinel (a UI-only concept) — computed once here
  // so the Review step display and the final save always agree.
  const displayAllergies = Array.from(
    new Set([...allergies.filter((a) => a !== NO_ALLERGIES_SENTINEL), ...parseCustomAllergies(customAllergyText)])
  );

  useEffect(() => {
    fadeAnim.setValue(0);
    slideAnim.setValue(30);
    progressAnim.setValue(((step - 1) / totalSteps) * 100);

    Animated.parallel([
      Animated.timing(progressAnim, {
        toValue: (step / totalSteps) * 100,
        duration: 450,
        useNativeDriver: false,
      }),
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 420,
        useNativeDriver: shouldUseNativeDriver,
      }),
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 420,
        useNativeDriver: shouldUseNativeDriver,
      }),
    ]).start();
  }, [step, shouldUseNativeDriver]);

  function updateDetail(conditionKey, patch) {
    setConditionDetails((prev) => ({
      ...prev,
      [conditionKey]: { ...prev[conditionKey], ...patch },
    }));
  }

  const title = t(`onb_title${step}`);
  const subtitle = t(`onb_subtitle${step}`);

  async function handleNext() {
    setError('');

    if (step < totalSteps) {
      setStep(step + 1);
      return;
    }

    setSubmitting(true);
    try {
      const parsedAge = parseInt(age.trim() || '25', 10);
      const parsedHeight = parseFloat(height.trim() || '170');
      const parsedWeight = parseFloat(weight.trim() || '70');
      const hMeters = parsedHeight / 100;
      const calculatedBmi = parseFloat((parsedWeight / (hMeters * hMeters)).toFixed(1));
      const bmiCategory = classifyBMI(calculatedBmi);
      const bmiSeverity = bmiToSeverity(bmiCategory);

      // Resolve each selected condition's final severity (number-derived
      // takes priority, then self-report, then a safe default) so the
      // scoring engine always has a usable tier.
      const resolvedDetails = {};
      conditions.forEach((key) => {
        const raw = conditionDetails[key] || {};
        let computed = null;
        if (key === 'Diabetes') {
          computed = classifyDiabetes({ hba1c: raw.hba1c, fastingGlucose: raw.fastingGlucose });
        } else if (key === 'Blood Pressure') {
          computed = classifyBloodPressure({ systolic: raw.systolic, diastolic: raw.diastolic });
        } else if (key === 'High Cholesterol') {
          computed = classifyCholesterol({ totalCholesterol: raw.totalCholesterol });
        }
        resolvedDetails[key] = { ...raw, severity: resolveSeverity(computed, raw.selfSeverity) };
      });

      // Merge in free-text "other" allergies, and drop the "None"
      // sentinel — it's a UI-only concept so the review step and
      // scoring engine never have to special-case it.
      await saveProfile({
        age: parsedAge,
        gender: gender || 'Other',
        height: parsedHeight,
        weight: parsedWeight,
        fitnessGoal: goal || 'General Health',
        dietaryPreference: dietaryPreference || 'Balanced Diet',
        allergies: displayAllergies,
        diseases: conditions || [],
        conditionDetails: resolvedDetails,
        lifeStage,
        bmi: calculatedBmi,
        bmiCategory,
        bmiSeverity,
      });

      await setOnboardingComplete(true);
      onComplete?.();
    } catch (err) {
      console.log('Error completing profile:', err);
      setError(t('onb_errSave'));
      setSubmitting(false);
    }
  }

  // ---- Condition detail panel renderer ----
  function renderConditionDetail(def) {
    const raw = conditionDetails[def.key] || {};

    if (def.detail === 'diabetes') {
      const computed = classifyDiabetes({ hba1c: raw.hba1c, fastingGlucose: raw.fastingGlucose });
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t('onb_diabetesType')}</Text>
          <InlinePills
            options={[
              { value: 'Type 1', label: t('onb_type1') },
              { value: 'Type 2', label: t('onb_type2') },
              { value: 'Prediabetes', label: t('onb_prediabetes') },
              { value: 'Gestational', label: t('onb_gestational') },
            ]}
            selected={raw.type}
            onSelect={(v) => updateDetail(def.key, { type: v })}
          />
          <Text style={styles.detailLabel}>{t('onb_hba1c')}</Text>
          <TextInput
            style={styles.detailInput}
            keyboardType="numeric"
            placeholder={t('common_egValue', { value: '7.2' })}
            placeholderTextColor={COLORS.outline}
            value={raw.hba1c != null ? String(raw.hba1c) : ''}
            onChangeText={(t) => updateDetail(def.key, { hba1c: t ? parseFloat(t) : null })}
          />
          <Text style={styles.detailLabel}>{t('onb_fasting')}</Text>
          <TextInput
            style={styles.detailInput}
            keyboardType="numeric"
            placeholder={t('common_egValue', { value: '130' })}
            placeholderTextColor={COLORS.outline}
            value={raw.fastingGlucose != null ? String(raw.fastingGlucose) : ''}
            onChangeText={(t) => updateDetail(def.key, { fastingGlucose: t ? parseFloat(t) : null })}
          />
          {computed ? (
            <SeverityGauge tier={computed} sourceLabel={t('onb_sourceDiabetes')} />
          ) : (
            <>
              <Text style={styles.detailLabel}>{t('onb_notSureControl')}</Text>
              <InlinePills
                options={SEVERITY_TIERS.map((t) => ({ value: t, label: SEVERITY_LABELS[t] }))}
                selected={raw.selfSeverity}
                onSelect={(v) => updateDetail(def.key, { selfSeverity: v })}
              />
              {raw.selfSeverity ? <SeverityGauge tier={raw.selfSeverity} /> : null}
            </>
          )}
        </View>
      );
    }

    if (def.detail === 'bloodPressure') {
      const computed = classifyBloodPressure({ systolic: raw.systolic, diastolic: raw.diastolic });
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t('onb_bpReading')}</Text>
          <View style={styles.detailInputRow}>
            <TextInput
              style={[styles.detailInput, styles.detailInputHalf]}
              keyboardType="numeric"
              placeholder="120"
              placeholderTextColor={COLORS.outline}
              value={raw.systolic != null ? String(raw.systolic) : ''}
              onChangeText={(t) => updateDetail(def.key, { systolic: t ? parseFloat(t) : null })}
            />
            <TextInput
              style={[styles.detailInput, styles.detailInputHalf]}
              keyboardType="numeric"
              placeholder="80"
              placeholderTextColor={COLORS.outline}
              value={raw.diastolic != null ? String(raw.diastolic) : ''}
              onChangeText={(t) => updateDetail(def.key, { diastolic: t ? parseFloat(t) : null })}
            />
          </View>
          {computed ? (
            <SeverityGauge tier={computed} sourceLabel={t('onb_sourceBp')} />
          ) : (
            <>
              <Text style={styles.detailLabel}>{t('onb_notSureLevel')}</Text>
              <InlinePills
                options={SEVERITY_TIERS.map((t) => ({ value: t, label: SEVERITY_LABELS[t] }))}
                selected={raw.selfSeverity}
                onSelect={(v) => updateDetail(def.key, { selfSeverity: v })}
              />
              {raw.selfSeverity ? <SeverityGauge tier={raw.selfSeverity} /> : null}
            </>
          )}
        </View>
      );
    }

    if (def.detail === 'cholesterol') {
      const computed = classifyCholesterol({ totalCholesterol: raw.totalCholesterol });
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t('onb_cholesterolReading')}</Text>
          <TextInput
            style={styles.detailInput}
            keyboardType="numeric"
            placeholder={t('common_egValue', { value: '210' })}
            placeholderTextColor={COLORS.outline}
            value={raw.totalCholesterol != null ? String(raw.totalCholesterol) : ''}
            onChangeText={(t) => updateDetail(def.key, { totalCholesterol: t ? parseFloat(t) : null })}
          />
          {computed ? (
            <SeverityGauge tier={computed} sourceLabel={t('onb_sourceCholesterol')} />
          ) : (
            <>
              <Text style={styles.detailLabel}>{t('onb_notSureLevel')}</Text>
              <InlinePills
                options={SEVERITY_TIERS.map((t) => ({ value: t, label: SEVERITY_LABELS[t] }))}
                selected={raw.selfSeverity}
                onSelect={(v) => updateDetail(def.key, { selfSeverity: v })}
              />
              {raw.selfSeverity ? <SeverityGauge tier={raw.selfSeverity} /> : null}
            </>
          )}
        </View>
      );
    }

    if (def.detail === 'severityOnly') {
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t(def.helpKey || 'onb_severity')}</Text>
          <InlinePills
            options={SEVERITY_TIERS.map((t) => ({ value: t, label: SEVERITY_LABELS[t] }))}
            selected={raw.selfSeverity}
            onSelect={(v) => updateDetail(def.key, { selfSeverity: v })}
          />
          {raw.selfSeverity ? <SeverityGauge tier={raw.selfSeverity} /> : null}
        </View>
      );
    }

    if (def.detail === 'kidneyStage') {
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t('onb_ckdStage')}</Text>
          <InlinePills
            options={[
              { value: 'stage1_2', label: t('onb_stage12') },
              { value: 'stage3', label: t('onb_stage3') },
              { value: 'stage4_5', label: t('onb_stage45') },
              { value: 'unsure', label: t('onb_notSure') },
            ]}
            selected={raw.stage}
            onSelect={(v) => updateDetail(def.key, { stage: v })}
          />
        </View>
      );
    }

    if (def.detail === 'thyroidType') {
      return (
        <View style={styles.detailPanel}>
          <Text style={styles.detailLabel}>{t('onb_diabetesType')}</Text>
          <InlinePills
            options={[
              { value: 'Hypothyroidism', label: t('onb_hypothyroid') },
              { value: 'Hyperthyroidism', label: t('onb_hyperthyroid') },
              { value: 'Not sure', label: t('onb_notSure') },
            ]}
            selected={raw.type}
            onSelect={(v) => updateDetail(def.key, { type: v })}
          />
        </View>
      );
    }

    return null;
  }

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
        <View style={styles.contentWrapper}>
          {/* Progress */}
          <View style={styles.progressContainer}>
            <Animated.View style={[styles.progressBar, { width: `${progressAnim}%` }]} />
          </View>
          <Text style={styles.stepCounter}>
            {t('onb_stepCounter', {
              step: String(step).padStart(2, '0'),
              total: String(totalSteps).padStart(2, '0'),
              label: t(STEP_LABELS[step - 1]).toUpperCase(),
            })}
          </Text>

          <Animated.Text style={[styles.title, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
            {title}
          </Animated.Text>
          <Animated.Text style={[styles.subtitle, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
            {subtitle}
          </Animated.Text>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          {/* Step 1 — Basic Info */}
          {step === 1 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <View style={styles.fieldCard}>
                <Text style={styles.fieldLabel}>{t('onb_age')}</Text>
                <TextInput
                  style={styles.fieldInput}
                  keyboardType="numeric"
                  placeholder="25"
                  placeholderTextColor={COLORS.outline}
                  value={age}
                  onChangeText={setAge}
                />
              </View>

              <View style={styles.fieldCard}>
                <Text style={styles.fieldLabel}>{t('onb_gender')}</Text>
                <View style={styles.chipRow}>
                  {[
                    { value: 'Male', key: 'gender_male' },
                    { value: 'Female', key: 'gender_female' },
                    { value: 'Other', key: 'gender_other' },
                  ].map((option) => (
                    <Chip key={option.value} label={t(option.key)} selected={gender === option.value} onPress={() => setGender(option.value)} />
                  ))}
                </View>
              </View>

              <View style={styles.inputsRow}>
                <View style={[styles.fieldCard, styles.inputHalf]}>
                  <Text style={styles.fieldLabel}>{t('onb_height')}</Text>
                  <TextInput
                    style={styles.fieldInput}
                    keyboardType="numeric"
                    placeholder="170"
                    placeholderTextColor={COLORS.outline}
                    value={height}
                    onChangeText={setHeight}
                  />
                </View>
                <View style={[styles.fieldCard, styles.inputHalf]}>
                  <Text style={styles.fieldLabel}>{t('onb_weight')}</Text>
                  <TextInput
                    style={styles.fieldInput}
                    keyboardType="numeric"
                    placeholder="70"
                    placeholderTextColor={COLORS.outline}
                    value={weight}
                    onChangeText={setWeight}
                  />
                </View>
              </View>

              <View style={styles.infoCard}>
                <Text style={styles.infoCardTitle}>{t('onb_whyTitle')}</Text>
                <Text style={styles.infoCardBody}>{t('onb_whyBody')}</Text>
                <View style={styles.infoCardList}>
                  <Text style={styles.infoCardListItem}>✓  {t('onb_why1')}</Text>
                  <Text style={styles.infoCardListItem}>✓  {t('onb_why2')}</Text>
                  <Text style={styles.infoCardListItem}>✓  {t('onb_why3')}</Text>
                </View>
              </View>

              <View style={styles.heroImageWrap}>
                <Image source={{ uri: pexelsUrl(8230033, 1000) }} style={styles.heroImage} resizeMode="cover" />
                <View style={styles.heroImageOverlay}>
                  <Text style={styles.heroImageCaption}>{t('onb_heroCaption')}</Text>
                </View>
              </View>
            </Animated.View>
          ) : null}

          {/* Step 2 — Health Goal (image cards) */}
          {step === 2 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <View style={styles.imageCardGrid}>
                {GOAL_OPTIONS.map((option) => {
                  const selected = goal === option.value;
                  return (
                    <TouchableOpacity
                      key={option.value}
                      style={[styles.imageCard, selected && styles.imageCardSelected]}
                      onPress={() => setGoal(option.value)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                    >
                      <Image source={{ uri: pexelsUrl(option.photoId) }} style={styles.imageCardPhoto} resizeMode="cover" />
                      {selected ? (
                        <View style={styles.imageCardCheck}>
                          <Text style={styles.imageCardCheckText}>✓</Text>
                        </View>
                      ) : null}
                      <View style={styles.imageCardBody}>
                        <Text style={styles.imageCardTitle}>{t(option.labelKey)}</Text>
                        <Text style={styles.imageCardSubtitle}>{t(option.descKey)}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </Animated.View>
          ) : null}

          {/* Step 3 — Diet Preference (image cards) */}
          {step === 3 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <View style={styles.imageCardGrid}>
                {DIET_PREFS.map((option) => {
                  const selected = dietaryPreference === option.value;
                  return (
                    <TouchableOpacity
                      key={option.value}
                      style={[styles.imageCard, selected && styles.imageCardSelected]}
                      onPress={() => setDietaryPreference(option.value)}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                    >
                      <Image source={{ uri: pexelsUrl(option.photoId) }} style={styles.imageCardPhoto} resizeMode="cover" />
                      {selected ? (
                        <View style={styles.imageCardCheck}>
                          <Text style={styles.imageCardCheckText}>✓</Text>
                        </View>
                      ) : null}
                      <View style={styles.imageCardBody}>
                        <Text style={styles.imageCardTitle}>{t(option.labelKey)}</Text>
                        <Text style={styles.imageCardSubtitle}>{t(option.subtitleKey)}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>
            </Animated.View>
          ) : null}

          {/* Step 4 — Allergies (image cards, multi-select) */}
          {step === 4 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <TouchableOpacity
                style={[styles.noAllergyCard, allergies.includes(NO_ALLERGIES_SENTINEL) && styles.noAllergyCardSelected]}
                onPress={() => setAllergies((prev) => toggleAllergy(prev, NO_ALLERGIES_SENTINEL))}
                accessibilityRole="button"
                accessibilityState={{ selected: allergies.includes(NO_ALLERGIES_SENTINEL) }}
              >
                <View style={[styles.noAllergyCheck, allergies.includes(NO_ALLERGIES_SENTINEL) && styles.noAllergyCheckSelected]}>
                  {allergies.includes(NO_ALLERGIES_SENTINEL) ? <Text style={styles.noAllergyCheckMark}>✓</Text> : null}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.noAllergyTitle}>{t('onb_noAllergies')}</Text>
                  <Text style={styles.noAllergySubtitle}>{t('onb_noAllergiesSub')}</Text>
                </View>
              </TouchableOpacity>

              <View
                style={[
                  styles.imageCardGrid,
                  allergies.includes(NO_ALLERGIES_SENTINEL) && styles.imageCardGridDisabled,
                ]}
                pointerEvents={allergies.includes(NO_ALLERGIES_SENTINEL) ? 'none' : 'auto'}
              >
                {ALLERGEN_OPTIONS.map((option) => {
                  const selected = allergies.includes(option.value);
                  return (
                    <TouchableOpacity
                      key={option.value}
                      style={[styles.imageCard, selected && styles.imageCardSelectedDanger]}
                      onPress={() => setAllergies((prev) => toggleAllergy(prev, option.value))}
                      accessibilityRole="button"
                      accessibilityState={{ selected }}
                    >
                      <Image source={{ uri: pexelsUrl(option.photoId) }} style={styles.imageCardPhoto} resizeMode="cover" />
                      {selected ? (
                        <View style={styles.imageCardCheckDanger}>
                          <Text style={styles.imageCardCheckText}>✓</Text>
                        </View>
                      ) : null}
                      <View style={styles.imageCardBody}>
                        <Text style={styles.imageCardTitle}>{t(option.labelKey)}</Text>
                        <Text style={styles.imageCardSubtitle}>{t(option.subtitleKey)}</Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </View>

              <View style={[styles.fieldCard, allergies.includes(NO_ALLERGIES_SENTINEL) && styles.imageCardGridDisabled]}>
                <Text style={styles.fieldLabel}>{t('onb_otherAllergies')}</Text>
                <TextInput
                  style={styles.fieldInput}
                  placeholder={t('onb_otherAllergiesPlaceholder')}
                  placeholderTextColor={COLORS.outline}
                  value={customAllergyText}
                  onChangeText={setCustomAllergyText}
                  editable={!allergies.includes(NO_ALLERGIES_SENTINEL)}
                />
                <Text style={styles.fieldHint}>{t('onb_otherAllergiesHint')}</Text>
              </View>
            </Animated.View>
          ) : null}

          {/* Step 5 — Health Conditions with severity detail */}
          {step === 5 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <View style={styles.fieldCard}>
                <Text style={styles.fieldLabel}>{t('profile_lifeStage')}</Text>
                <InlinePills
                  options={[
                    { value: 'none', label: t('ls_none') },
                    { value: 'pregnant', label: t('ls_pregnant') },
                    { value: 'breastfeeding', label: t('ls_breastfeeding') },
                  ]}
                  selected={lifeStage}
                  onSelect={setLifeStage}
                />
              </View>

              <View style={styles.conditionSummaryRow}>
                <Text style={styles.conditionSummaryText}>
                  {conditions.length === 0
                    ? t('onb_noConditions')
                    : t('onb_conditionsSelected', { count: conditions.length })}
                </Text>
              </View>

              {CONDITION_CATEGORIES.map((cat) => {
                const defsInCategory = CONDITION_DEFS.filter((d) => d.category === cat.key);
                if (defsInCategory.length === 0) return null;
                return (
                  <View key={cat.key} style={styles.categoryGroup}>
                    <View style={styles.categoryHeaderRow}>
                      <View style={[styles.categoryMark, { borderColor: cat.accent }]}>
                        <Text style={[styles.categoryMarkText, { color: cat.accent }]}>{cat.mark}</Text>
                      </View>
                      <Text style={styles.categoryLabel}>{t(cat.labelKey)}</Text>
                      <View style={[styles.categoryRule, { backgroundColor: cat.accent }]} />
                    </View>

                    <View style={styles.conditionList}>
                      {defsInCategory.map((def) => {
                        const selected = conditions.includes(def.key);
                        return (
                          <View
                            key={def.key}
                            style={[
                              styles.conditionCard,
                              selected && { borderColor: cat.accent, borderLeftWidth: 3 },
                            ]}
                          >
                            <TouchableOpacity
                              style={styles.conditionHeader}
                              onPress={() => setConditions((prev) => toggle(prev, def.key))}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                            >
                              <View
                                style={[
                                  styles.conditionCheckbox,
                                  selected && { backgroundColor: cat.accent, borderColor: cat.accent },
                                ]}
                              >
                                {selected ? <Text style={styles.conditionCheckboxMark}>✓</Text> : null}
                              </View>
                              <Text style={styles.conditionTitle}>{t(def.labelKey)}</Text>
                            </TouchableOpacity>
                            {selected ? renderConditionDetail(def) : null}
                          </View>
                        );
                      })}
                    </View>
                  </View>
                );
              })}
            </Animated.View>
          ) : null}

          {/* Step 6 — Review */}
          {step === 6 ? (
            <Animated.View style={[styles.section, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
              <View style={styles.reviewDarkCard}>
                <Text style={styles.reviewDarkLabel}>{t('onb_memberIdentity')}</Text>
                <Text style={styles.reviewDarkName}>{user?.name || t('onb_yourProfile')}</Text>
                <View style={styles.reviewDarkRow}>
                  <View>
                    <Text style={styles.reviewDarkLabel}>{t('onb_ageGender')}</Text>
                    <Text style={styles.reviewDarkValue}>{age || '—'} / {t(`gender_${gender === 'Male' ? 'male' : gender === 'Female' ? 'female' : 'other'}`)}</Text>
                  </View>
                  <View>
                    <Text style={styles.reviewDarkLabel}>{t('onb_focusArea')}</Text>
                    <Text style={styles.reviewDarkValue}>{goal ? t(GOAL_OPTIONS.find((g) => g.value === goal)?.labelKey || 'goal_general') : '—'}</Text>
                  </View>
                </View>
              </View>

              <View style={styles.summaryCard}>
                <Text style={styles.summaryTitle}>{t('onb_baseline')}</Text>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{t('onb_heightWeight')}</Text>
                  <Text style={styles.summaryValue}>{height || '—'} cm / {weight || '—'} kg</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{t('onb_dietStyle')}</Text>
                  <Text style={styles.summaryValue}>
                    {dietaryPreference
                      ? t(DIET_PREFS.find((d) => d.value === dietaryPreference)?.labelKey || 'diet_vegetarian')
                      : t('onb_balancedDiet')}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{t('profile_lifeStage')}</Text>
                  <Text style={styles.summaryValue}>
                    {t(`ls_${lifeStage === 'none' ? 'none' : lifeStage === 'pregnant' ? 'pregnant' : 'breastfeeding'}`)}
                  </Text>
                </View>
              </View>

              <View style={styles.summaryCard}>
                <Text style={styles.summaryTitle}>{t('onb_dietarySafety')}</Text>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{t('profile_allergies')}</Text>
                  <Text style={styles.summaryValue}>
                    {displayAllergies.length
                      ? displayAllergies.map((a) => {
                          const option = ALLERGEN_OPTIONS.find((o) => o.value === a);
                          return option ? t(option.labelKey) : a;
                        }).join(', ')
                      : t('onb_noAllergies')}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>{t('profile_conditions')}</Text>
                  <Text style={styles.summaryValue}>
                    {conditions.length
                      ? conditions.map((c) => {
                          const def = CONDITION_DEFS.find((d) => d.key === c);
                          return def ? t(def.labelKey) : c;
                        }).join(', ')
                      : t('onb_none')}
                  </Text>
                </View>
              </View>

              <Text style={styles.reviewFooterText}>{t('onb_reviewFooter')}</Text>
            </Animated.View>
          ) : null}

          {/* Bottom navigation */}
          <View style={styles.navRow}>
            {step > 1 ? (
              <TouchableOpacity style={styles.backButton} onPress={() => setStep(step - 1)} accessibilityRole="button">
                <Text style={styles.backButtonText}>{'\u2039'} {t('onb_back')}</Text>
              </TouchableOpacity>
            ) : (
              <View style={styles.backButtonSpacer} />
            )}

            <TouchableOpacity
              style={[styles.nextButton, submitting && styles.buttonDisabled]}
              onPress={handleNext}
              disabled={submitting}
              accessibilityRole="button"
            >
              <Text style={styles.nextButtonText}>
                {step === totalSteps ? t('onb_complete') : t('common_continue')} {'\u203A'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  container: {
    padding: SPACING.lg,
    gap: SPACING.lg,
    paddingBottom: 80,
    minHeight: '100%',
    flexGrow: 1,
    alignItems: 'center',
  },
  contentWrapper: {
    width: '100%',
    maxWidth: 640,
    alignSelf: 'center',
  },
  progressContainer: {
    height: 4,
    backgroundColor: COLORS.borderLight,
    borderRadius: 2,
    marginBottom: SPACING.md,
    overflow: 'hidden',
  },
  progressBar: {
    height: '100%',
    backgroundColor: VIBRANT.coral,
    borderRadius: 2,
  },
  stepCounter: {
    fontSize: 11,
    fontWeight: '700',
    color: VIBRANT.coralDark,
    letterSpacing: 1.5,
    fontFamily: FONT_FAMILIES.label,
    marginBottom: SPACING.sm,
  },
  title: {
    fontSize: FONT_SIZES.xxl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  subtitle: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 21,
    fontFamily: FONT_FAMILIES.body,
    marginTop: SPACING.xs,
    maxWidth: 480,
  },
  section: {
    gap: SPACING.md,
    marginTop: SPACING.lg,
  },

  // Step 1 field cards
  fieldCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 1,
    fontFamily: FONT_FAMILIES.label,
  },
  fieldInput: {
    fontSize: FONT_SIZES.lg,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
    paddingVertical: 4,
  },
  inputsRow: {
    flexDirection: 'row',
    gap: SPACING.md,
  },
  inputHalf: {
    flex: 1,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  fieldHint: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 16,
  },

  // "No known allergies" card (step 4)
  noAllergyCard: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1.5,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
  },
  noAllergyCardSelected: {
    borderColor: COLORS.secondary,
    backgroundColor: COLORS.surfaceContainer,
  },
  noAllergyCheck: {
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noAllergyCheckSelected: {
    backgroundColor: COLORS.secondary,
    borderColor: COLORS.secondary,
  },
  noAllergyCheckMark: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: '800',
  },
  noAllergyTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  noAllergySubtitle: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
  },
  imageCardGridDisabled: {
    opacity: 0.35,
  },

  // Health conditions step (step 5) — category grouping + summary
  conditionSummaryRow: {
    paddingVertical: SPACING.xs,
  },
  conditionSummaryText: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },
  categoryGroup: {
    gap: SPACING.sm,
  },
  categoryHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  categoryMark: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  categoryMarkText: {
    fontSize: 12,
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.headline,
  },
  categoryLabel: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  categoryRule: {
    flex: 1,
    height: 1,
    opacity: 0.25,
  },

  // Severity gauge — the visual centerpiece: turns a computed or
  // self-reported severity into a real clinical-style readout.
  gauge: {
    marginTop: SPACING.sm,
    gap: 6,
  },
  gaugeTrack: {
    flexDirection: 'row',
    height: 8,
    borderRadius: 4,
    overflow: 'visible',
    position: 'relative',
  },
  gaugeSegment: {
    flex: 1,
    backgroundColor: COLORS.surfaceContainer,
    marginRight: 3,
  },
  gaugeSegmentFirst: {
    borderTopLeftRadius: 4,
    borderBottomLeftRadius: 4,
  },
  gaugeSegmentLast: {
    borderTopRightRadius: 4,
    borderBottomRightRadius: 4,
    marginRight: 0,
  },
  gaugeMarker: {
    position: 'absolute',
    top: -3,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 3,
    backgroundColor: COLORS.surfaceContainerLowest,
    marginLeft: -7,
    ...SHADOWS.subtle,
  },
  gaugeLabelRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  gaugeLabel: {
    fontSize: 10,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.label,
    fontWeight: '600',
  },
  gaugeSource: {
    fontSize: 10,
    color: COLORS.outline,
    fontFamily: FONT_FAMILIES.body,
    fontStyle: 'italic',
    marginTop: 2,
  },

  // Dark "why we need this" info card
  infoCard: {
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.sm,
    ...SHADOWS.editorial,
  },
  infoCardTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '700',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
  },
  infoCardBody: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.primaryFixed,
    lineHeight: 21,
    fontFamily: FONT_FAMILIES.body,
  },
  infoCardList: {
    gap: 6,
    marginTop: SPACING.xs,
  },
  infoCardListItem: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '600',
    color: COLORS.secondaryFixed,
    fontFamily: FONT_FAMILIES.label,
  },

  // Bottom hero image (step 1)
  heroImageWrap: {
    borderRadius: RADIUS.lg,
    overflow: 'hidden',
    height: 160,
    ...SHADOWS.subtle,
  },
  heroImage: {
    width: '100%',
    height: '100%',
    backgroundColor: COLORS.surfaceContainer,
  },
  heroImageOverlay: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    backgroundColor: 'rgba(37,22,14,0.55)',
  },
  heroImageCaption: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontStyle: 'italic',
    fontFamily: FONT_FAMILIES.headline,
    fontWeight: '700',
  },

  // Image selection cards (goals / allergies)
  imageCardGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.md,
    justifyContent: 'space-between',
  },
  imageCard: {
    width: '48%',
    minWidth: 220,
    flexGrow: 1,
    borderRadius: RADIUS.lg,
    overflow: 'hidden',
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 2,
    borderColor: 'transparent',
    ...SHADOWS.subtle,
  },
  imageCardSelected: {
    borderColor: VIBRANT.coral,
  },
  imageCardSelectedDanger: {
    borderColor: COLORS.error,
  },
  imageCardPhoto: {
    width: '100%',
    height: 110,
    backgroundColor: COLORS.surfaceContainer,
  },
  imageCardCheck: {
    position: 'absolute',
    top: SPACING.sm,
    right: SPACING.sm,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: VIBRANT.coral,
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageCardCheckDanger: {
    position: 'absolute',
    top: SPACING.sm,
    right: SPACING.sm,
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: COLORS.error,
    alignItems: 'center',
    justifyContent: 'center',
  },
  imageCardCheckText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
  },
  imageCardBody: {
    padding: SPACING.md,
    gap: 4,
  },
  imageCardTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  imageCardSubtitle: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    lineHeight: 16,
    fontFamily: FONT_FAMILIES.body,
  },

  // Pill grids (diet preference)
  pillGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },

  // Health condition list (step 5)
  conditionList: {
    gap: SPACING.sm,
  },
  conditionCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    overflow: 'hidden',
  },
  conditionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
  },
  conditionCheckbox: {
    width: 22,
    height: 22,
    borderRadius: 6,
    borderWidth: 2,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  conditionCheckboxSelected: {
    backgroundColor: COLORS.secondary,
    borderColor: COLORS.secondary,
  },
  conditionCheckboxMark: {
    color: COLORS.white,
    fontSize: 13,
    fontWeight: '800',
  },
  conditionTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  detailPanel: {
    paddingHorizontal: SPACING.md,
    paddingBottom: SPACING.md,
    gap: SPACING.xs,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
    paddingTop: SPACING.sm,
  },
  detailLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.5,
    fontFamily: FONT_FAMILIES.label,
    marginTop: SPACING.xs,
  },
  detailInput: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 8,
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  detailInputRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  detailInputHalf: {
    flex: 1,
  },
  detailComputed: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
    marginTop: SPACING.xs,
  },
  inlinePillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs,
  },
  inlinePill: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 6,
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  inlinePillSelected: {
    backgroundColor: COLORS.secondary,
    borderColor: COLORS.secondary,
  },
  inlinePillText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '600',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  inlinePillTextSelected: {
    color: COLORS.white,
  },

  // Review step
  reviewDarkCard: {
    backgroundColor: COLORS.primary,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.md,
    ...SHADOWS.editorial,
  },
  reviewDarkLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondaryFixed,
    letterSpacing: 1,
    fontFamily: FONT_FAMILIES.label,
  },
  reviewDarkName: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
    marginTop: 2,
  },
  reviewDarkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: SPACING.sm,
  },
  reviewDarkValue: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
  },
  summaryCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    ...SHADOWS.subtle,
  },
  summaryTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    marginBottom: SPACING.xs,
  },
  summaryRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderLight,
  },
  summaryLabel: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.label,
    fontWeight: '600',
  },
  summaryValue: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
    fontWeight: '600',
    maxWidth: '60%',
    textAlign: 'right',
  },
  reviewFooterText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 20,
    textAlign: 'center',
    paddingHorizontal: SPACING.md,
  },

  errorText: {
    color: COLORS.error,
    fontSize: FONT_SIZES.sm,
    textAlign: 'center',
    marginVertical: SPACING.xs,
    fontFamily: FONT_FAMILIES.body,
  },

  // Bottom nav
  navRow: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.xl,
    alignItems: 'center',
  },
  backButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    paddingHorizontal: SPACING.lg,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  backButtonSpacer: {
    minWidth: 1,
  },
  backButtonText: {
    color: COLORS.text,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  nextButton: {
    flex: 1,
    backgroundColor: VIBRANT.coral,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
    ...SHADOWS.subtle,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  nextButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.5,
  },
});
