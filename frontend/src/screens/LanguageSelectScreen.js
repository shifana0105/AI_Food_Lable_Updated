import { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  useWindowDimensions,
} from 'react-native';

import { LANGUAGES, translate, useI18n } from '../i18n';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';

// First launch only. A user who has never used the app should not be met
// by an English login page they may not read. Until a language is saved,
// AppNavigator shows this screen instead of Login / Register.
//
// Each option is written in its own script, so the choice is readable
// whatever language the app is in. The heading and the button follow the
// highlighted option, so the user sees their choice applied immediately.
// Tapping Continue saves it through the normal i18n persistence.
export default function LanguageSelectScreen({ navigation, route }) {
  const { language, setLanguage } = useI18n();
  const [selected, setSelected] = useState(language || 'en');
  const { width } = useWindowDimensions();
  const twoColumns = width >= 480;
  // When Login or Register opens this screen, the screen name is passed
  // in `from`. After Continue we go back to that screen with the new
  // language applied. On first launch there is no `from`: saving the
  // language lets AppNavigator show Login on its own.
  const returnTo = route?.params?.from;

  const text = (key) => translate(selected, key);

  async function handleContinue() {
    await setLanguage(selected);
    if (returnTo && navigation?.canGoBack?.()) navigation.goBack();
  }

  return (
    <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
      <View style={styles.card}>
        <View style={styles.brandMark}>
          <Text style={styles.brandMarkText}>NUTRISCAN</Text>
        </View>

        <View style={styles.header}>
          <Text style={styles.title}>{text('lang_title')}</Text>
          <Text style={styles.subtitle}>{text('lang_subtitle')}</Text>
        </View>

        <View style={styles.options}>
          {LANGUAGES.map((lang) => {
            const active = lang.code === selected;
            return (
              <TouchableOpacity
                key={lang.code}
                onPress={() => setSelected(lang.code)}
                activeOpacity={0.85}
                style={[
                  styles.option,
                  twoColumns ? styles.optionHalf : null,
                  active ? styles.optionActive : null,
                ]}
                accessibilityRole="radio"
                accessibilityState={{ selected: active }}
                accessibilityLabel={lang.nativeLabel}
              >
                <Text style={[styles.optionText, active ? styles.optionTextActive : null]}>
                  {lang.nativeLabel}
                </Text>
                <View style={[styles.optionDot, active ? styles.optionDotActive : null]} />
              </TouchableOpacity>
            );
          })}
        </View>

        <TouchableOpacity
          style={styles.button}
          onPress={handleContinue}
          accessibilityRole="button"
          accessibilityLabel={text('common_continue')}
        >
          <Text style={styles.buttonText}>{text('common_continue')}</Text>
        </TouchableOpacity>

        <Text style={styles.hint}>{text('lang_changeLater')}</Text>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: SPACING.lg,
    backgroundColor: COLORS.background,
  },
  card: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderRadius: RADIUS.lg,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    padding: SPACING.xl,
    gap: SPACING.lg,
    maxWidth: 560,
    width: '100%',
    ...SHADOWS.editorial,
  },
  brandMark: {
    alignSelf: 'center',
  },
  brandMarkText: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 3,
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },
  header: {
    alignItems: 'center',
    gap: SPACING.sm,
  },
  title: {
    fontSize: FONT_SIZES.xxl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    textAlign: 'center',
  },
  subtitle: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 20,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.body,
  },
  options: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  option: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 14,
    paddingHorizontal: SPACING.md,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceContainer,
  },
  optionHalf: {
    width: '48%',
    flexGrow: 1,
    flexBasis: '45%',
  },
  optionActive: {
    borderColor: COLORS.secondary,
    backgroundColor: COLORS.secondaryFixed,
  },
  optionText: {
    fontSize: FONT_SIZES.md,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  optionTextActive: {
    color: COLORS.onSecondaryFixedVariant,
  },
  optionDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 1.5,
    borderColor: COLORS.outlineVariant,
    backgroundColor: 'transparent',
  },
  optionDotActive: {
    borderColor: COLORS.secondary,
    backgroundColor: COLORS.secondary,
  },
  button: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    ...SHADOWS.subtle,
    width: '100%',
  },
  buttonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.5,
  },
  hint: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.body,
  },
});
