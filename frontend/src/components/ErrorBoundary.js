import { Component } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, ScrollView, Platform } from 'react-native';

import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';

/**
 * Catches JavaScript errors thrown anywhere in the component tree
 * below it, logs them, and renders a friendly fallback instead of
 * letting the error bubble up and white-screen the entire app.
 *
 * React error boundaries must be class components — hooks cannot
 * implement getDerivedStateFromError/componentDidCatch — so this is
 * one of the few class components in the app by necessity.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error) {
    return { hasError: true, error };
  }

  componentDidCatch(error, errorInfo) {
    // In development this is the most useful signal; in a real
    // production deployment this is the place to forward to a crash
    // reporting service (Sentry, Bugsnag, etc.) if/when one is added.
    console.error('Unhandled UI error caught by ErrorBoundary:', error, errorInfo);
  }

  handleReset = () => {
    this.setState({ hasError: false, error: null });
  };

  render() {
    if (this.state.hasError) {
      return (
        <ScrollView contentContainerStyle={styles.container}>
          <View style={styles.card}>
            <Text style={styles.title}>Something went wrong</Text>
            <Text style={styles.body}>
              This screen ran into an unexpected error. Your data is safe — try again,
              or restart the app if the problem continues.
            </Text>
            {__DEV__ && this.state.error ? (
              <View style={styles.debugBox}>
                <Text style={styles.debugText}>{String(this.state.error?.message || this.state.error)}</Text>
              </View>
            ) : null}
            <TouchableOpacity style={styles.button} onPress={this.handleReset} accessibilityRole="button">
              <Text style={styles.buttonText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        </ScrollView>
      );
    }

    return this.props.children;
  }
}

const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.lg,
    backgroundColor: COLORS.background,
    minHeight: Platform.OS === 'web' ? '100vh' : undefined,
  },
  card: {
    maxWidth: 440,
    width: '100%',
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.xl,
    alignItems: 'center',
    gap: SPACING.sm,
    ...SHADOWS.editorial,
  },
  title: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    textAlign: 'center',
  },
  body: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 21,
    fontFamily: FONT_FAMILIES.body,
  },
  debugBox: {
    width: '100%',
    backgroundColor: COLORS.surfaceContainer,
    borderRadius: RADIUS.md,
    padding: SPACING.sm,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  debugText: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.error,
    fontFamily: FONT_FAMILIES.body,
  },
  button: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 12,
    paddingHorizontal: SPACING.xl,
    marginTop: SPACING.sm,
    ...SHADOWS.subtle,
  },
  buttonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
