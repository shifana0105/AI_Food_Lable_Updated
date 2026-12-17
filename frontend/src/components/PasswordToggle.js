import { View, TouchableOpacity, StyleSheet } from 'react-native';

import { useI18n } from '../i18n';
import { COLORS } from '../constants/theme';

// Eye button for a password field. Pressing it only switches the field
// between hidden and visible text — it never changes, clears or submits
// the value. The eye is drawn with views, so the app needs no icon
// package, and it keeps the same shape on web and native.
//
// On the web the control renders as a div with role="button", so a click
// cannot submit the surrounding form.
export default function PasswordToggle({ visible, onPress }) {
  const { t } = useI18n();

  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.button}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={t(visible ? 'common_hidePassword' : 'common_showPassword')}
      accessibilityState={{ expanded: visible }}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
    >
      <View style={styles.icon}>
        <View style={[styles.eye, visible ? styles.eyeOpen : null]}>
          <View style={[styles.pupil, visible ? styles.pupilOpen : null]} />
        </View>
        {visible ? null : <View style={styles.slash} />}
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  icon: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eye: {
    width: 22,
    height: 14,
    borderRadius: 11,
    borderWidth: 1.8,
    borderColor: COLORS.textMuted,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyeOpen: {
    borderColor: COLORS.secondary,
  },
  pupil: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: COLORS.textMuted,
  },
  pupilOpen: {
    backgroundColor: COLORS.secondary,
  },
  slash: {
    position: 'absolute',
    width: 26,
    height: 1.8,
    borderRadius: 1,
    backgroundColor: COLORS.textMuted,
    transform: [{ rotate: '-45deg' }],
  },
});
