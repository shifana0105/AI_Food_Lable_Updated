import { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Animated,
  Image,
  useWindowDimensions,
} from 'react-native';

import { useAuth } from '../context/AuthContext';
import { useI18n } from '../i18n';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';

export default function RegisterScreen({ navigation }) {
  const { register } = useAuth();
  const { t } = useI18n();
  const { width } = useWindowDimensions();
  const isDesktop = Platform.OS === 'web' && width >= 900;

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(30)).current;

  useEffect(() => {
    const shouldUseNativeDriver = Platform.OS !== 'web';
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 800,
        useNativeDriver: shouldUseNativeDriver,
      }),
      Animated.spring(slideAnim, {
        toValue: 0,
        friction: 8,
        tension: 40,
        useNativeDriver: shouldUseNativeDriver,
      }),
    ]).start();
  }, [fadeAnim, slideAnim]);

  async function handleRegister() {
    setError('');

    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();

    if (!cleanName || !cleanEmail || !password) {
      setError(t('register_errFields'));
      return;
    }
    const EMAIL_REGEX = /^\S+@\S+\.\S+$/;
    if (!EMAIL_REGEX.test(cleanEmail)) {
      setError(t('register_errEmail'));
      return;
    }
    if (password.length < 6) {
      setError(t('register_errShort'));
      return;
    }
    if (password !== confirmPassword) {
      setError(t('register_errMismatch'));
      return;
    }

    setSubmitting(true);
    try {
      await register(cleanName, cleanEmail, password);
    } catch (e) {
      setError(e.message || t('register_errGeneric'));
    } finally {
      setSubmitting(false);
    }
  }

  const form = (
    <Animated.View style={[styles.formWrap, { opacity: fadeAnim, transform: [{ translateY: slideAnim }] }]}>
      <View style={styles.brandMark}>
        <Text style={styles.brandMarkText}>NUTRISCAN</Text>
      </View>

      <View style={styles.header}>
        <Text style={styles.title}>{t('register_title')}</Text>
        <Text style={styles.subtitle}>{t('register_subtitle')}</Text>
      </View>

      <View style={styles.form}>
        <View style={styles.field}>
          <Text style={styles.label}>{t('register_name')}</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder={t('register_namePlaceholder')}
            placeholderTextColor={COLORS.outline}
            autoComplete="name"
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('login_email')}</Text>
          <TextInput
            style={styles.input}
            value={email}
            onChangeText={setEmail}
            placeholder={t('login_emailPlaceholder')}
            placeholderTextColor={COLORS.outline}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('login_password')}</Text>
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder={t('register_passwordPlaceholder')}
            placeholderTextColor={COLORS.outline}
            secureTextEntry
            autoComplete="new-password"
          />
        </View>

        <View style={styles.field}>
          <Text style={styles.label}>{t('register_confirm')}</Text>
          <TextInput
            style={styles.input}
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            placeholder={t('register_repeatPlaceholder')}
            placeholderTextColor={COLORS.outline}
            secureTextEntry
            autoComplete="new-password"
          />
        </View>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.button, submitting && styles.buttonDisabled]}
          onPress={handleRegister}
          disabled={submitting}
          accessibilityRole="button"
        >
          {submitting ? (
            <ActivityIndicator color={COLORS.white} />
          ) : (
            <Text style={styles.buttonText}>{t('register_button')}</Text>
          )}
        </TouchableOpacity>
      </View>

      <View style={styles.footer}>
        <Text style={styles.footerText}>{t('register_haveAccount')}</Text>
        <TouchableOpacity onPress={() => navigation.navigate('Login')} accessibilityRole="link">
          <Text style={styles.footerLink}>{t('register_logIn')}</Text>
        </TouchableOpacity>
      </View>
    </Animated.View>
  );

  if (isDesktop) {
    return (
      <View style={styles.splitContainer}>
        <View style={styles.splitPanel}>
          <Image
            source={{ uri: 'https://images.pexels.com/photos/1458694/pexels-photo-1458694.jpeg?auto=compress&cs=tinysrgb&w=1400' }}
            style={styles.splitImage}
            resizeMode="cover"
          />
          <View style={styles.splitOverlay} />
          <View style={styles.splitCaption}>
            <Text style={styles.splitCaptionKicker}>{t('register_kicker')}</Text>
            <Text style={styles.splitCaptionTitle}>{t('register_captionTitle')}</Text>
            <Text style={styles.splitCaptionBody}>{t('register_captionBody')}</Text>
          </View>
        </View>
        <ScrollView style={styles.splitFormPanel} contentContainerStyle={styles.splitFormContent}>
          {form}
        </ScrollView>
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView contentContainerStyle={styles.container} keyboardShouldPersistTaps="handled">
        <View style={styles.mobileCard}>
          <Image
            source={{ uri: 'https://images.pexels.com/photos/1458694/pexels-photo-1458694.jpeg?auto=compress&cs=tinysrgb&w=1200' }}
            style={styles.heroImage}
            resizeMode="cover"
          />
          {form}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },

  // --- Desktop split-screen layout ---
  splitContainer: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: COLORS.background,
    minHeight: '100%',
  },
  splitPanel: {
    flex: 1,
    maxWidth: 640,
  },
  splitImage: {
    ...StyleSheet.absoluteFillObject,
    width: '100%',
    height: '100%',
  },
  splitOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(37,22,14,0.55)',
  },
  splitCaption: {
    flex: 1,
    justifyContent: 'flex-end',
    padding: SPACING.xxl,
  },
  splitCaptionKicker: {
    color: COLORS.secondaryFixed,
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 2,
    fontFamily: FONT_FAMILIES.label,
    marginBottom: SPACING.sm,
  },
  splitCaptionTitle: {
    color: COLORS.white,
    fontSize: 40,
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.headline,
    lineHeight: 46,
    marginBottom: SPACING.md,
  },
  splitCaptionBody: {
    color: 'rgba(255,255,255,0.82)',
    fontSize: FONT_SIZES.md,
    lineHeight: 24,
    fontFamily: FONT_FAMILIES.body,
    maxWidth: 420,
  },
  splitFormPanel: {
    flex: 1,
  },
  splitFormContent: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.xxl,
  },

  // --- Mobile stacked layout ---
  container: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  mobileCard: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderRadius: RADIUS.lg,
    ...SHADOWS.editorial,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    overflow: 'hidden',
    maxWidth: 450,
    width: '100%',
    alignSelf: 'center',
  },
  heroImage: {
    width: '100%',
    height: 140,
  },

  // --- Shared form ---
  formWrap: {
    gap: SPACING.xl,
    maxWidth: 400,
    width: '100%',
    padding: SPACING.xl,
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
    textAlign: 'center',
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },
  form: {
    gap: SPACING.md,
  },
  field: {
    gap: SPACING.xs,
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
  error: {
    color: COLORS.error,
    fontSize: FONT_SIZES.sm,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.body,
  },
  button: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: SPACING.sm,
    ...SHADOWS.subtle,
    width: '100%',
  },
  buttonDisabled: {
    opacity: 0.7,
  },
  buttonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
    letterSpacing: 0.5,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: SPACING.xs,
  },
  footerText: {
    color: COLORS.textMuted,
    fontSize: FONT_SIZES.sm,
    fontFamily: FONT_FAMILIES.body,
  },
  footerLink: {
    color: COLORS.secondary,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
