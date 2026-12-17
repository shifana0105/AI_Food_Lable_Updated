import { useEffect, useState, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
  Alert,
  Platform,
  Animated,
  Modal,
  Dimensions,
} from 'react-native';

import { getProfile, saveProfile, updatePassword, updateEmail, getStoredUser } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import Chip from '../components/Chip';
import { classifyBMI, bmiToSeverity } from '../utils/clinicalThresholds';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, VIBRANT, STATUS } from '../constants/theme';

// Roman-numeral section markers + a distinct accent color per section —
// mirrors the numbered-section pattern from onboarding's health
// conditions step, applied consistently across the whole profile page.
const SECTION_ACCENTS = {
  personal: { numeral: 'I', color: VIBRANT.coral, bg: VIBRANT.coralLight },
  goals: { numeral: 'II', color: VIBRANT.gold, bg: VIBRANT.goldLight },
  diet: { numeral: 'III', color: VIBRANT.sage, bg: VIBRANT.sageLight },
  allergies: { numeral: 'IV', color: STATUS.high, bg: STATUS.highBg },
  conditions: { numeral: 'V', color: VIBRANT.plum, bg: VIBRANT.plumLight },
  lifeStage: { numeral: 'VI', color: VIBRANT.teal, bg: VIBRANT.tealLight },
};

function SectionBadge({ section }) {
  const a = SECTION_ACCENTS[section];
  return (
    <View style={[styles.sectionBadge, { backgroundColor: a.bg, borderColor: a.color }]}>
      <Text style={[styles.sectionBadgeText, { color: a.color }]}>{a.numeral}</Text>
    </View>
  );
}

// Stored values stay in English (they are sent to the backend and used
// by the scoring rules); only what the user sees is translated.
const GENDERS = [
  { value: 'Male', key: 'gender_male' },
  { value: 'Female', key: 'gender_female' },
  { value: 'Other', key: 'gender_other' },
];
const GOALS = [
  { value: 'Weight Loss', key: 'goal_weightLoss' },
  { value: 'Muscle Gain', key: 'goal_muscleGain' },
  { value: 'Maintain Weight', key: 'goal_maintain' },
  { value: 'General Health', key: 'goal_general' },
];
const DIET_PREFS = [
  { value: 'Vegetarian', key: 'diet_vegetarian' },
  { value: 'Vegan', key: 'diet_vegan' },
  { value: 'Jain', key: 'diet_jain' },
  { value: 'Eggetarian', key: 'diet_eggetarian' },
  { value: 'Non-Vegetarian', key: 'diet_nonveg' },
  { value: 'Pescatarian', key: 'diet_pescatarian' },
  { value: 'Halal', key: 'diet_halal' },
  { value: 'Kosher', key: 'diet_kosher' },
  { value: 'Keto', key: 'diet_keto' },
  { value: 'Paleo', key: 'diet_paleo' },
];
const ALLERGY_OPTIONS = [
  { value: 'Peanuts', key: 'allergy_peanuts' },
  { value: 'Dairy', key: 'allergy_dairy' },
  { value: 'Gluten', key: 'allergy_gluten' },
  { value: 'Soy', key: 'allergy_soy' },
  { value: 'Eggs', key: 'allergy_eggs' },
  { value: 'Shellfish', key: 'allergy_shellfish' },
  { value: 'Tree Nuts', key: 'allergy_treeNuts' },
  { value: 'Fish', key: 'allergy_fish' },
  { value: 'Sesame', key: 'allergy_sesame' },
];
// Obesity is intentionally excluded — it's auto-derived from BMI
// (see the BMI card below), matching how onboarding handles it.
const DISEASE_OPTIONS = [
  { value: 'Diabetes', key: 'cond_diabetes' },
  { value: 'Blood Pressure', key: 'cond_bp' },
  { value: 'High Cholesterol', key: 'cond_cholesterol' },
  { value: 'Heart Disease', key: 'cond_heart' },
  { value: 'Kidney Disease', key: 'cond_kidney' },
  { value: 'Thyroid', key: 'cond_thyroid' },
  { value: 'IBS', key: 'cond_ibs' },
  { value: 'Lactose Intolerance', key: 'cond_lactose' },
];
const LIFE_STAGES = [
  { value: 'none', key: 'ls_none' },
  { value: 'pregnant', key: 'ls_pregnant' },
  { value: 'breastfeeding', key: 'ls_breastfeeding' },
];

function computeBmi(heightCm, weightKg) {
  const h = parseFloat(heightCm);
  const w = parseFloat(weightKg);
  if (!h || !w || h <= 0) return null;
  const m = h / 100;
  return Math.round((w / (m * m)) * 10) / 10;
}

const BMI_LABEL_KEYS = {
  underweight: 'bmi_underweight', normal: 'bmi_normal', overweight: 'bmi_overweight',
  obese1: 'bmi_obese1', obese2: 'bmi_obese2', obese3: 'bmi_obese3',
};

function bmiCategoryInfo(bmi) {
  const category = classifyBMI(bmi);
  if (!category) return null;
  const labels = BMI_LABEL_KEYS;
  const severity = bmiToSeverity(category);
  const colorMap = {
    null: { color: STATUS.info, bg: STATUS.infoBg }, // normal/underweight — no severity tier
    mild: { color: STATUS.moderate, bg: STATUS.moderateBg },
    moderate: { color: '#D68A1F', bg: STATUS.moderateBg },
    severe: { color: STATUS.high, bg: STATUS.highBg },
  };
  const { color, bg } = colorMap[severity ?? 'null'];
  return { label: labels[category] || null, color, bg };
}

function toggle(list, value) {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export default function ProfileScreen() {
  const { logout } = useAuth();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [offline, setOffline] = useState(false);
  const [saved, setSaved] = useState(false);
  
  const [menuVisible, setMenuVisible] = useState(false);
  const [passwordModalVisible, setPasswordModalVisible] = useState(false);
  const [emailModalVisible, setEmailModalVisible] = useState(false);
  const [currentUser, setCurrentUser] = useState(null);
  
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [updating, setUpdating] = useState(false);
  
  const slideAnim = useRef(new Animated.Value(Dimensions.get('window').width)).current;
  const overlayAnim = useRef(new Animated.Value(0)).current;

  const [age, setAge] = useState('');
  const [gender, setGender] = useState(null);
  const [height, setHeight] = useState('');
  const [weight, setWeight] = useState('');
  const [fitnessGoal, setFitnessGoal] = useState(null);
  const { t, language, setLanguage, languages } = useI18n();
  const [dietaryPreference, setDietaryPreference] = useState(null);
  const [allergies, setAllergies] = useState([]);
  const [diseases, setDiseases] = useState([]);
  const [lifeStage, setLifeStage] = useState('none');
  // Preserved as-is (not directly editable here) so a save from this
  // screen never wipes out the detailed severity data — HbA1c, blood
  // pressure readings, CKD stage, etc. — captured during onboarding.
  // Editing that level of detail happens during onboarding; this
  // screen only adds/removes which conditions apply.
  const [conditionDetails, setConditionDetails] = useState({});

  const bmi = computeBmi(height, weight);
  const bmiInfo = bmiCategoryInfo(bmi);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const data = await getProfile();
        if (!mounted || !data) return;
        if (data.age != null) setAge(String(data.age));
        if (data.gender) setGender(data.gender);
        if (data.height != null) setHeight(String(data.height));
        if (data.weight != null) setWeight(String(data.weight));
        if (data.fitnessGoal) setFitnessGoal(data.fitnessGoal);
        if (data.dietaryPreference) setDietaryPreference(data.dietaryPreference);
        if (Array.isArray(data.allergies)) setAllergies(data.allergies);
        if (Array.isArray(data.diseases)) setDiseases(data.diseases);
        if (data.lifeStage) setLifeStage(data.lifeStage);
        if (data.conditionDetails && typeof data.conditionDetails === 'object') {
          setConditionDetails(data.conditionDetails);
        }
        
        const user = await getStoredUser();
        if (user && mounted) setCurrentUser(user);
      } catch {
        if (mounted) setOffline(true);
      } finally {
        if (mounted) setLoading(false);
      }
    })();
    return () => {
      mounted = false;
    };
  }, []);

  const openMenu = () => {
    setMenuVisible(true);
    Animated.parallel([
      Animated.timing(slideAnim, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(overlayAnim, {
        toValue: 1,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start();
  };

  const closeMenu = () => {
    Animated.parallel([
      Animated.timing(slideAnim, {
        toValue: Dimensions.get('window').width,
        duration: 300,
        useNativeDriver: true,
      }),
      Animated.timing(overlayAnim, {
        toValue: 0,
        duration: 300,
        useNativeDriver: true,
      }),
    ]).start(() => setMenuVisible(false));
  };

  const handleLogout = async () => {
    try {
      await logout();
      closeMenu();
    } catch (err) {
      console.log("Logout failed:", err);
    }
  };

  const handleUpdatePassword = async () => {
    if (!currentPassword || !newPassword || !confirmPassword) {
      Alert.alert(t('profile_errorTitle'), t('profile_errFields'));
      return;
    }
    if (newPassword !== confirmPassword) {
      Alert.alert(t('profile_errorTitle'), t('profile_errMismatch'));
      return;
    }
    if (newPassword.length < 6) {
      Alert.alert(t('profile_errorTitle'), t('profile_errShort'));
      return;
    }

    setUpdating(true);
    try {
      await updatePassword(currentPassword, newPassword);
      Alert.alert(t('profile_successTitle'), t('profile_okPassword'));
      setPasswordModalVisible(false);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      Alert.alert(t('profile_errorTitle'), t('profile_errUpdate'));
    } finally {
      setUpdating(false);
    }
  };

  const handleUpdateEmail = async () => {
    if (!newEmail || !newEmail.includes('@')) {
      Alert.alert(t('profile_errorTitle'), t('profile_errEmail'));
      return;
    }

    setUpdating(true);
    try {
      const result = await updateEmail(newEmail);
      setCurrentUser({ ...currentUser, email: result.email });
      Alert.alert(t('profile_successTitle'), t('profile_okEmail'));
      setEmailModalVisible(false);
      setNewEmail('');
    } catch (error) {
      Alert.alert(t('profile_errorTitle'), t('profile_errUpdate'));
    } finally {
      setUpdating(false);
    }
  };

  async function handleSave() {
    setSaved(false);

    const bmiCategoryValue = classifyBMI(bmi);
    const bmiSeverityValue = bmiToSeverity(bmiCategoryValue);

    // Any condition toggled on here that has no prior detail entry
    // (i.e. wasn't set up with a specific number/severity during
    // onboarding) gets a safe 'moderate' default, matching how
    // onboarding resolves severity — never left undefined.
    const resolvedDetails = {};
    diseases.forEach((key) => {
      resolvedDetails[key] = conditionDetails[key] || { severity: 'moderate' };
    });

    const profile = {
      age: age ? parseInt(age, 10) : null,
      gender,
      height: height ? parseFloat(height) : null,
      weight: weight ? parseFloat(weight) : null,
      bmi,
      bmiCategory: bmiCategoryValue,
      bmiSeverity: bmiSeverityValue,
      fitnessGoal,
      dietaryPreference,
      allergies,
      diseases,
      conditionDetails: resolvedDetails,
      lifeStage,
    };

    setSaving(true);
    try {
      await saveProfile(profile);
      setSaved(true);
      setOffline(false);
    } catch (e) {
      const msg = t('profile_saveFailed');
      if (Platform.OS === 'web') {
        setOffline(true);
      } else {
        Alert.alert(t('profile_saveFailedTitle'), msg);
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color={COLORS.secondary} />
      </View>
    );
  }

  return (
    <View style={styles.flex}>
      <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
        <TouchableOpacity style={styles.menuButton} onPress={openMenu}>
          <Text style={styles.menuButtonText}>{t('profile_menuButton')}</Text>
        </TouchableOpacity>

        {offline ? (
          <View style={styles.banner}>
            <Text style={styles.bannerText}>{t('profile_offline')}</Text>
          </View>
        ) : null}
        {saved ? (
          <View style={styles.bannerOk}>
            <Text style={styles.bannerOkText}>{t('profile_saved')}</Text>
          </View>
        ) : null}

        <Text style={styles.pageTitle}>{t('profile_title')}</Text>
        <Text style={styles.pageSubtitle}>{t('profile_subtitle')}</Text>

        {/* Personal Details Card */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.personal.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="personal" />
            <Text style={styles.bentoTitle}>{t('profile_personalDetails')}</Text>
          </View>
          <View style={styles.rowInputs}>
            <View style={styles.inputHalf}>
              <Text style={styles.label}>{t('profile_age')}</Text>
              <TextInput
                style={styles.input}
                value={age}
                onChangeText={setAge}
                keyboardType="numeric"
                placeholder={t('common_egValue', { value: '25' })}
                placeholderTextColor={COLORS.textMuted}
              />
            </View>
            <View style={styles.inputHalf}>
              <Text style={styles.label}>{t('profile_gender')}</Text>
              <View style={styles.chipRow}>
                {GENDERS.map((g) => (
                  <Chip key={g.value} label={t(g.key)} selected={gender === g.value} onPress={() => setGender(g.value)} />
                ))}
              </View>
            </View>
          </View>
          <View style={styles.rowInputs}>
            <View style={styles.inputHalf}>
              <Text style={styles.label}>{t('profile_height')}</Text>
              <TextInput
                style={styles.input}
                value={height}
                onChangeText={setHeight}
                keyboardType="numeric"
                placeholder={t('common_egValue', { value: '170' })}
                placeholderTextColor={COLORS.textMuted}
              />
            </View>
            <View style={styles.inputHalf}>
              <Text style={styles.label}>{t('profile_weight')}</Text>
              <TextInput
                style={styles.input}
                value={weight}
                onChangeText={setWeight}
                keyboardType="numeric"
                placeholder={t('common_egValue', { value: '65' })}
                placeholderTextColor={COLORS.textMuted}
              />
            </View>
          </View>

          {/* BMI */}
          <View style={styles.bmiCard}>
            <View>
              <Text style={styles.bmiLabel}>{t('profile_bmi')}</Text>
              <Text style={styles.bmiValue}>{bmi != null ? bmi : '--'}</Text>
            </View>
            {bmiInfo ? (
              <View style={[styles.bmiBadge, { backgroundColor: bmiInfo.bg }]}>
                <Text style={[styles.bmiBadgeText, { color: bmiInfo.color }]}>{t(bmiInfo.label)}</Text>
              </View>
            ) : null}
          </View>
        </View>

        {/* Health Goals */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.goals.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="goals" />
            <Text style={styles.bentoTitle}>{t('profile_healthGoals')}</Text>
          </View>
          <View style={styles.chipRow}>
            {GOALS.map((g) => (
              <Chip key={g.value} label={t(g.key)} selected={fitnessGoal === g.value} onPress={() => setFitnessGoal(g.value)} />
            ))}
          </View>
        </View>

        {/* Dietary Preference */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.diet.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="diet" />
            <Text style={styles.bentoTitle}>{t('profile_dietPref')}</Text>
          </View>
          <View style={styles.chipRow}>
            {DIET_PREFS.map((d) => (
              <Chip
                key={d.value}
                label={t(d.key)}
                selected={dietaryPreference === d.value}
                onPress={() => setDietaryPreference(d.value)}
              />
            ))}
          </View>
        </View>

        {/* Allergies */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.allergies.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="allergies" />
            <Text style={styles.bentoTitle}>{t('profile_allergies')}</Text>
          </View>
          <Text style={styles.sectionHint}>{t('profile_allergiesHint')}</Text>
          <View style={styles.chipRow}>
            {ALLERGY_OPTIONS.map((a) => (
              <Chip
                key={a.value}
                label={t(a.key)}
                danger
                selected={allergies.includes(a.value)}
                onPress={() => setAllergies((prev) => toggle(prev, a.value))}
              />
            ))}
          </View>
        </View>

        {/* Health Conditions */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.conditions.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="conditions" />
            <Text style={styles.bentoTitle}>{t('profile_conditions')}</Text>
          </View>
          <Text style={styles.sectionHint}>{t('profile_conditionsHint')}</Text>
          <View style={styles.chipRow}>
            {DISEASE_OPTIONS.map((d) => (
              <Chip
                key={d.value}
                label={t(d.key)}
                danger
                selected={diseases.includes(d.value)}
                onPress={() => setDiseases((prev) => toggle(prev, d.value))}
              />
            ))}
          </View>
          <Text style={styles.sectionHint}>{t('profile_conditionsNote')}</Text>
        </View>

        {/* Life Stage */}
        <View style={[styles.bentoCard, { borderTopColor: SECTION_ACCENTS.lifeStage.color, borderTopWidth: 3 }]}>
          <View style={styles.bentoTitleRow}>
            <SectionBadge section="lifeStage" />
            <Text style={styles.bentoTitle}>{t('profile_lifeStage')}</Text>
          </View>
          <Text style={styles.sectionHint}>{t('profile_lifeStageHint')}</Text>
          <View style={styles.chipRow}>
            {LIFE_STAGES.map((ls) => (
              <Chip
                key={ls.value}
                label={t(ls.key)}
                selected={lifeStage === ls.value}
                onPress={() => setLifeStage(ls.value)}
              />
            ))}
          </View>
        </View>

        <TouchableOpacity
          style={[styles.saveButton, saving && styles.saveButtonDisabled]}
          onPress={handleSave}
          disabled={saving}
          accessibilityRole="button"
        >
          {saving ? (
            <ActivityIndicator color={COLORS.white} />
          ) : (
            <Text style={styles.saveButtonText}>{t('profile_save')}</Text>
          )}
        </TouchableOpacity>
      </ScrollView>

      {/* Sliding Menu */}
      {menuVisible && (
        <>
          <Animated.View style={[styles.overlay, { opacity: overlayAnim }]} />
          <Animated.View style={[styles.slidingMenu, { transform: [{ translateX: slideAnim }] }]}>
            <View style={styles.menuHeader}>
              <Text style={styles.menuTitle}>{t('profile_menu')}</Text>
              <TouchableOpacity onPress={closeMenu}>
                <Text style={styles.closeButton}>{t('common_close')}</Text>
              </TouchableOpacity>
            </View>
            
            {currentUser && (
              <View style={styles.userInfo}>
                <Text style={styles.userName}>{currentUser.name || t('profile_user')}</Text>
                <Text style={styles.userEmail}>{currentUser.email || t('profile_noEmail')}</Text>
              </View>
            )}
            
            <View style={styles.menuItems}>
              <View style={{ paddingHorizontal: SPACING.lg, paddingBottom: SPACING.md, gap: 4 }}>
                <Text style={styles.menuItemText}>{t('profile_language')}</Text>
                <Text style={{ fontSize: 11, color: COLORS.textMuted }}>{t('profile_languageHint')}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
                  {languages.map((lang) => (
                    <TouchableOpacity
                      key={lang.code}
                      onPress={() => setLanguage(lang.code)}
                      accessibilityRole="button"
                      style={{
                        paddingHorizontal: 12,
                        paddingVertical: 7,
                        borderRadius: 999,
                        borderWidth: 1,
                        borderColor: language === lang.code ? COLORS.secondary : COLORS.border,
                        backgroundColor: language === lang.code ? COLORS.secondary : 'transparent',
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 12,
                          fontWeight: '700',
                          fontFamily: FONT_FAMILIES.label,
                          color: language === lang.code ? COLORS.white : COLORS.text,
                        }}
                      >
                        {lang.nativeLabel}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              </View>

              <TouchableOpacity 
                style={styles.menuItem} 
                onPress={() => {
                  closeMenu();
                  setPasswordModalVisible(true);
                }}
              >
                <Text style={styles.menuItemText}>{t('profile_changePassword')}</Text>
              </TouchableOpacity>
              
              <TouchableOpacity 
                style={styles.menuItem} 
                onPress={() => {
                  closeMenu();
                  setEmailModalVisible(true);
                }}
              >
                <Text style={styles.menuItemText}>{t('profile_updateEmail')}</Text>
              </TouchableOpacity>
              
              <TouchableOpacity 
                style={[styles.menuItem, styles.logoutItem]} 
                onPress={handleLogout}
              >
                <Text style={[styles.menuItemText, styles.logoutText]}>{t('profile_logout')}</Text>
              </TouchableOpacity>
            </View>
          </Animated.View>
        </>
      )}

      {/* Password Update Modal */}
      <Modal
        visible={passwordModalVisible}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setPasswordModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>{t('profile_changePassword')}</Text>
            
            <Text style={styles.modalLabel}>{t('profile_currentPassword')}</Text>
            <TextInput
              style={styles.modalInput}
              value={currentPassword}
              onChangeText={setCurrentPassword}
              secureTextEntry
              placeholder={t('profile_enterCurrent')}
              placeholderTextColor={COLORS.textMuted}
            />
            
            <Text style={styles.modalLabel}>{t('profile_newPassword')}</Text>
            <TextInput
              style={styles.modalInput}
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              placeholder={t('profile_enterNew')}
              placeholderTextColor={COLORS.textMuted}
            />
            
            <Text style={styles.modalLabel}>{t('profile_confirmPassword')}</Text>
            <TextInput
              style={styles.modalInput}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              placeholder={t('profile_confirmNew')}
              placeholderTextColor={COLORS.textMuted}
            />
            
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => {
                  setPasswordModalVisible(false);
                  setCurrentPassword('');
                  setNewPassword('');
                  setConfirmPassword('');
                }}
              >
                <Text style={styles.cancelButtonText}>{t('common_cancel')}</Text>
              </TouchableOpacity>
              
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton]}
                onPress={handleUpdatePassword}
                disabled={updating}
              >
                {updating ? (
                  <ActivityIndicator color={COLORS.white} />
                ) : (
                  <Text style={styles.confirmButtonText}>{t('common_update')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Email Update Modal */}
      <Modal
        visible={emailModalVisible}
        transparent={true}
        animationType="slide"
        onRequestClose={() => setEmailModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <Text style={styles.modalTitle}>{t('profile_updateEmail')}</Text>
            
            <Text style={styles.modalLabel}>{t('profile_currentEmail')}</Text>
            <Text style={styles.currentEmail}>{currentUser?.email || t('profile_noEmailSet')}</Text>
            
            <Text style={styles.modalLabel}>{t('profile_newEmail')}</Text>
            <TextInput
              style={styles.modalInput}
              value={newEmail}
              onChangeText={setNewEmail}
              keyboardType="email-address"
              placeholder={t('profile_enterNewEmail')}
              placeholderTextColor={COLORS.textMuted}
              autoCapitalize="none"
            />
            
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={[styles.modalButton, styles.cancelButton]}
                onPress={() => {
                  setEmailModalVisible(false);
                  setNewEmail('');
                }}
              >
                <Text style={styles.cancelButtonText}>{t('common_cancel')}</Text>
              </TouchableOpacity>
              
              <TouchableOpacity
                style={[styles.modalButton, styles.confirmButton]}
                onPress={handleUpdateEmail}
                disabled={updating}
              >
                {updating ? (
                  <ActivityIndicator color={COLORS.white} />
                ) : (
                  <Text style={styles.confirmButtonText}>{t('common_update')}</Text>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.background,
  },
  container: {
    padding: SPACING.lg,
    paddingBottom: 100,
    gap: SPACING.lg,
    maxWidth: 800,
    width: '100%',
    alignSelf: 'center',
  },
  pageTitle: {
    fontSize: FONT_SIZES.xxl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    marginTop: SPACING.md,
  },
  pageSubtitle: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },
  bentoCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    ...SHADOWS.subtle,
  },
  bentoTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  bentoTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    marginBottom: SPACING.xs,
  },
  sectionBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sectionBadgeText: {
    fontSize: 12,
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.headline,
  },
  banner: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.errorContainer,
  },
  bannerText: {
    color: COLORS.primaryLight,
    fontSize: FONT_SIZES.xs,
    lineHeight: 18,
    fontFamily: FONT_FAMILIES.body,
  },
  bannerOk: {
    backgroundColor: COLORS.secondaryFixed,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
  },
  bannerOkText: {
    color: COLORS.primaryLight,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.body,
  },
  sectionTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    marginTop: SPACING.md,
  },
  sectionHint: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    marginBottom: SPACING.xs,
  },
  rowInputs: {
    flexDirection: 'row',
    gap: SPACING.md,
    flexWrap: 'wrap',
  },
  inputHalf: {
    flex: 1,
    gap: SPACING.xs,
    minWidth: 140,
    maxWidth: 200,
  },
  label: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '600',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  input: {
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 12,
    fontSize: FONT_SIZES.md,
    color: COLORS.text,
    width: '100%',
    fontFamily: FONT_FAMILIES.body,
  },
  chipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  bmiCard: {
    marginTop: SPACING.md,
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  bmiLabel: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.label,
  },
  bmiValue: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.headline,
  },
  bmiBadge: {
    backgroundColor: COLORS.secondaryFixed,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: 6,
  },
  bmiBadgeText: {
    color: COLORS.primaryLight,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  saveButton: {
    marginTop: SPACING.lg,
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    maxWidth: 500,
    width: '100%',
    alignSelf: 'center',
    ...SHADOWS.subtle,
  },
  saveButtonDisabled: {
    opacity: 0.7,
  },
  saveButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.5,
  },
  menuButton: {
    position: 'absolute',
    top: SPACING.lg,
    right: SPACING.lg,
    zIndex: 10,
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.md,
    paddingVertical: 8,
  },
  menuButtonText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    zIndex: 100,
  },
  slidingMenu: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: 280,
    backgroundColor: COLORS.surfaceContainerLowest,
    zIndex: 101,
    shadowColor: '#3C2A21',
    shadowOffset: { width: -2, height: 0 },
    shadowOpacity: 0.12,
    shadowRadius: 40,
    elevation: 8,
  },
  menuHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: SPACING.lg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderLight,
  },
  menuTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  closeButton: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.label,
  },
  userInfo: {
    padding: SPACING.lg,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.borderLight,
  },
  userName: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
    marginBottom: 4,
  },
  userEmail: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  menuItems: {
    padding: SPACING.sm,
  },
  menuItem: {
    padding: SPACING.md,
    borderRadius: RADIUS.md,
    marginBottom: SPACING.xs,
  },
  menuItemText: {
    fontSize: FONT_SIZES.md,
    color: COLORS.text,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.body,
  },
  logoutItem: {
    marginTop: SPACING.lg,
    backgroundColor: COLORS.surfaceContainer,
  },
  logoutText: {
    color: COLORS.error,
    fontFamily: FONT_FAMILIES.body,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.lg,
  },
  modalContent: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    width: '100%',
    maxWidth: 400,
  },
  modalTitle: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.text,
    marginBottom: SPACING.lg,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.headline,
  },
  modalLabel: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '600',
    color: COLORS.text,
    marginBottom: SPACING.xs,
    marginTop: SPACING.md,
    fontFamily: FONT_FAMILIES.label,
  },
  modalInput: {
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 12,
    fontSize: FONT_SIZES.md,
    color: COLORS.text,
    width: '100%',
    fontFamily: FONT_FAMILIES.body,
  },
  currentEmail: {
    fontSize: FONT_SIZES.md,
    color: COLORS.textMuted,
    marginBottom: SPACING.md,
    padding: SPACING.md,
    backgroundColor: COLORS.surfaceContainer,
    borderRadius: RADIUS.md,
    fontFamily: FONT_FAMILIES.body,
  },
  modalButtons: {
    flexDirection: 'row',
    gap: SPACING.md,
    marginTop: SPACING.lg,
  },
  modalButton: {
    flex: 1,
    paddingVertical: 12,
    borderRadius: RADIUS.full,
    alignItems: 'center',
  },
  cancelButton: {
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  cancelButtonText: {
    color: COLORS.text,
    fontSize: FONT_SIZES.md,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.label,
  },
  confirmButton: {
    backgroundColor: COLORS.secondary,
  },
  confirmButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
