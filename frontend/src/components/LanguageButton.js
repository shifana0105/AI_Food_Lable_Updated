import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';

import { useI18n } from '../i18n';
import { COLORS, RADIUS, FONT_FAMILIES } from '../constants/theme';

// A small language button for the Login and Register screens. It opens the
// language picker; the picker returns to the screen that opened it.
// The globe is drawn with views, so no icon package is needed.
function GlobeIcon() {
  return (
    <View style={styles.globe}>
      <View style={styles.globeLineH} />
      <View style={styles.globeLineV} />
    </View>
  );
}

export default function LanguageButton({ onPress }) {
  const { t } = useI18n();
  const label = t('auth_changeLanguage');

  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.button}
      activeOpacity={0.8}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
    >
      <GlobeIcon />
      <Text style={styles.label}>{label}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 10,
    borderRadius: RADIUS.full,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  globe: {
    width: 16,
    height: 16,
    borderRadius: 8,
    borderWidth: 1.5,
    borderColor: COLORS.secondary,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  globeLineH: {
    position: 'absolute',
    width: '100%',
    height: 1,
    backgroundColor: COLORS.secondary,
  },
  globeLineV: {
    position: 'absolute',
    width: 6,
    height: '100%',
    borderRadius: 4,
    borderWidth: 1,
    borderColor: COLORS.secondary,
  },
  label: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.label,
  },
});
