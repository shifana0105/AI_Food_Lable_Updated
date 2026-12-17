import { useState, useEffect } from 'react';
import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Image, ActivityIndicator, Linking } from 'react-native';

import { findAlternatives, getProfile } from '../services/api';
import { personalizeAlternative, hasDietConflict } from '../utils/personalization';
import { useI18n } from '../i18n';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, STATUS } from '../constants/theme';

const GRADE_COLORS = { A: '#2E7D32', B: '#5B8C3A', C: '#B08900', D: '#C4551F', E: '#BA1A1A' };

function GradeBadge({ grade, size = 44 }) {
  const color = GRADE_COLORS[grade] || COLORS.outline;
  return (
    <View style={[styles.gradeBadge, { width: size, height: size, borderRadius: size / 2, borderColor: color }]}>
      <Text style={[styles.gradeBadgeText, { color, fontSize: size * 0.45 }]}>{grade || '?'}</Text>
    </View>
  );
}

function ComparisonRow({ label, ours, theirs, unit, lowerIsBetter = true }) {
  const hasBoth = ours != null && theirs != null;
  const theirsIsBetter = hasBoth && (lowerIsBetter ? theirs < ours : theirs > ours);
  const oursIsBetter = hasBoth && (lowerIsBetter ? ours < theirs : ours > theirs);
  return (
    <View style={styles.compRow}>
      <Text style={styles.compLabel}>{label}</Text>
      <View style={styles.compValues}>
        <Text style={[styles.compValue, oursIsBetter && styles.compValueBetter]}>
          {ours != null ? `${ours}${unit}` : '—'}
        </Text>
        <Text style={styles.compVs}>{t('cmp_vs')}</Text>
        <Text style={[styles.compValue, theirsIsBetter && styles.compValueBetter]}>
          {theirs != null ? `${theirs}${unit}` : '—'}
        </Text>
      </View>
    </View>
  );
}

export default function CompareScreen({ navigation, route }) {
  const { t } = useI18n();
  const { productName, grade, ourStats, ingredients } = route.params ?? {};

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [category, setCategory] = useState(null);
  const [alternatives, setAlternatives] = useState([]);
  const [rawCount, setRawCount] = useState(0);
  const [hasProfile, setHasProfile] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  async function load() {
    setLoading(true);
    setError('');
    // Opening the Compare tab directly has no scanned product context.
    // Do not call the alternatives endpoint without a grade; show a
    // clear empty state instead of a 400 error.
    if (!grade) {
      setCategory(null);
      setAlternatives([]);
      setRawCount(0);
      setHasProfile(false);
      setLoading(false);
      return;
    }
    try {
      // The user's profile drives filtering and ranking below — this
      // is what makes "better alternatives" mean "better FOR YOU"
      // rather than just "a higher Nutri-Score", reusing the exact
      // same personalization engine already used for the scanned
      // product itself (utils/personalization.js).
      const profile = await getProfile().catch(() => null);
      setHasProfile(!!profile);

      const result = await findAlternatives(productName, grade, ingredients);
      setCategory(result?.category ?? null);
      const rawAlternatives = Array.isArray(result?.alternatives) ? result.alternatives : [];
      setRawCount(rawAlternatives.length);

      let ranked = rawAlternatives;
      if (profile) {
        ranked = rawAlternatives
          .map((alt) => personalizeAlternative(profile, alt))
          // A "better alternative" that's actually unsafe for THIS
          // user (allergy conflict) or violates their stated diet
          // defeats the entire point of the feature — these are
          // excluded outright, not just down-ranked.
          .filter((alt) => !alt.personalizedMatch.unsafe)
          .filter((alt) => !hasDietConflict(alt.personalizedMatch))
          // Rank by personalized fit first (this IS the point of the
          // feature), falling back to Nutri-Score grade as a
          // tiebreaker when personalized scores are equal.
          .sort((a, b) => {
            const scoreDiff = (b.personalizedMatch.score ?? 0) - (a.personalizedMatch.score ?? 0);
            if (scoreDiff !== 0) return scoreDiff;
            return (a.gradeRank ?? 5) - (b.gradeRank ?? 5);
          });
      }

      setAlternatives(ranked);
      setSelectedIndex(0);
    } catch (e) {
      setError(t('cmp_errLoad'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selected = alternatives[selectedIndex];
  const filteredOutCount = rawCount - alternatives.length;

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      <Text style={styles.title}>{t('cmp_title')}</Text>
      <Text style={styles.subtitle}>
        {productName ? t('cmp_subtitleNamed', { name: productName }) : t('cmp_subtitleGeneric')}
        {grade ? t('cmp_subtitleRated', { grade }) : t('cmp_subtitleEnd')}
      </Text>

      {loading ? (
        <View style={styles.centerBlock}>
          <ActivityIndicator color={COLORS.secondary} size="large" />
          <Text style={styles.loadingText}>{t('result_searching')}</Text>
        </View>
      ) : error ? (
        <View style={styles.centerBlock}>
          <Text style={styles.errorTitle}>{t('cmp_errTitle')}</Text>
          <Text style={styles.errorText}>{error}</Text>
          <TouchableOpacity style={styles.retryButton} onPress={load} accessibilityRole="button">
            <Text style={styles.retryButtonText}>{t('common_tryAgain')}</Text>
          </TouchableOpacity>
        </View>
      ) : alternatives.length === 0 ? (
        <View style={styles.centerBlock}>
          <Text style={styles.errorTitle}>
            {!grade
              ? t('cmp_noScanTitle')
              : rawCount > 0
              ? t('cmp_noSafeTitle')
              : category
              ? t('cmp_noRatedTitle')
              : t('cmp_noInfoTitle')}
          </Text>
          <Text style={styles.errorText}>
            {!grade
              ? t('cmp_noScanBody')
              : rawCount > 0
              ? t('cmp_noSafeBody', { count: rawCount })
              : category
              ? t('cmp_noRatedBody')
              : t('cmp_noInfoBody')}
          </Text>
        </View>
      ) : (
        <>
          <Text style={styles.selectHeading}>
            {t(hasProfile ? 'cmp_foundMatched' : 'cmp_found', { count: alternatives.length })}
          </Text>
          {hasProfile && filteredOutCount > 0 ? (
            <Text style={styles.filteredNote}>{t('cmp_filtered', { count: filteredOutCount })}</Text>
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.productPicker}>
            {alternatives.map((product, index) => {
              const isSelected = index === selectedIndex;
              const fit = product.personalizedMatch;
              return (
                <TouchableOpacity
                  key={product.barcode || index}
                  onPress={() => setSelectedIndex(index)}
                  accessibilityRole="button"
                  style={[styles.optionCard, isSelected && styles.optionCardSelected]}
                >
                  {product.imageUrl ? (
                    <Image source={{ uri: product.imageUrl }} style={styles.optionImage} resizeMode="cover" />
                  ) : (
                    <View style={[styles.optionImage, styles.optionImagePlaceholder]} />
                  )}
                  <View style={styles.optionHeader}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.optionName} numberOfLines={2}>{product.name}</Text>
                      <Text style={styles.optionBrand}>{product.brand}</Text>
                      {fit?.score != null ? (
                        <Text style={styles.optionFit}>{t('result_fitForYou', { score: fit.score })}</Text>
                      ) : null}
                    </View>
                    <GradeBadge grade={product.grade} size={36} />
                  </View>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          {selected ? (
            <View style={styles.detailCard}>
              {selected.imageUrl ? (
                <Image source={{ uri: selected.imageUrl }} style={styles.heroImage} resizeMode="cover" />
              ) : null}

              <View style={styles.detailHeader}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.detailLabel}>{t('cmp_realProduct')}</Text>
                  <Text style={styles.detailName}>{selected.name}</Text>
                  <Text style={styles.detailBrand}>{selected.brand}{selected.quantity ? ` · ${selected.quantity}` : ''}</Text>
                </View>
                <GradeBadge grade={selected.grade} size={56} />
              </View>

              {selected.personalizedMatch ? (
                <View style={styles.fitCard}>
                  <View style={styles.fitHeaderRow}>
                    <Text style={styles.fitTitle}>{t('cmp_betterMatchTitle')}</Text>
                    <Text style={styles.fitScore}>{selected.personalizedMatch.score}/100</Text>
                  </View>
                  {(selected.personalizedMatch.positives || []).slice(0, 3).map((reason, i) => (
                    <Text key={i} style={styles.fitReason}>✓ {t(reason.key, reason.vars)}</Text>
                  ))}
                  {(selected.personalizedMatch.positives || []).length === 0 ? (
                    <Text style={styles.fitReason}>{t('cmp_betterMatchDefault')}</Text>
                  ) : null}
                </View>
              ) : null}

              <View style={styles.compSection}>
                <Text style={styles.compSectionTitle}>{t('cmp_compTitle')}</Text>
                <ComparisonRow label={t('nutrient_energy')} ours={ourStats?.energy_100g} theirs={selected.energy_100g} unit=" kcal" />
                <ComparisonRow label={t('nutrient_sugars')} ours={ourStats?.sugars_100g} theirs={selected.sugars_100g} unit="g" />
                <ComparisonRow label={t('nutrient_saturated_fat')} ours={ourStats?.saturatedFat_100g} theirs={selected.saturatedFat_100g} unit="g" />
                <ComparisonRow label={t('nutrient_sodium')} ours={ourStats?.sodium_100g} theirs={selected.sodium_100g} unit="g" />
                <ComparisonRow label={t('nutrient_protein')} ours={ourStats?.protein_100g} theirs={selected.protein_100g} unit="g" lowerIsBetter={false} />
              </View>

              {selected.barcode ? (
                <TouchableOpacity
                  onPress={() => Linking.openURL(`https://world.openfoodfacts.org/product/${selected.barcode}`)}
                  accessibilityRole="link"
                  style={styles.offLink}
                >
                  <Text style={styles.offLinkText}>{t('cmp_offLink')}</Text>
                </TouchableOpacity>
              ) : null}
            </View>
          ) : null}

          <Text style={styles.attribution}>{t('cmp_attribution')}</Text>
        </>
      )}

      <TouchableOpacity style={styles.button} onPress={() => navigation.goBack()} accessibilityRole="button">
        <Text style={styles.buttonText}>{t('cmp_backToResult')}</Text>
      </TouchableOpacity>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  container: {
    padding: SPACING.lg,
    gap: SPACING.md,
    paddingBottom: 100,
    maxWidth: 800,
    width: '100%',
    alignSelf: 'center',
  },
  title: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  subtitle: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },
  centerBlock: {
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: SPACING.xxl,
  },
  loadingText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  errorTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    textAlign: 'center',
  },
  errorText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    textAlign: 'center',
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
    maxWidth: 460,
  },
  retryButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.xl,
    paddingVertical: 10,
    marginTop: SPACING.xs,
  },
  retryButtonText: {
    color: COLORS.white,
    fontWeight: '700',
    fontSize: FONT_SIZES.sm,
    fontFamily: FONT_FAMILIES.label,
  },
  selectHeading: {
    fontSize: FONT_SIZES.md,
    color: COLORS.text,
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.body,
  },
  filteredNote: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontStyle: 'italic',
    lineHeight: 17,
    marginTop: -SPACING.xs,
  },
  productPicker: { gap: SPACING.md, paddingRight: SPACING.lg, paddingBottom: SPACING.xs },
  optionCard: {
    width: 200,
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.sm,
    gap: SPACING.sm,
  },
  optionCardSelected: {
    borderColor: COLORS.secondary,
    ...SHADOWS.subtle,
  },
  optionImage: {
    width: '100%',
    height: 110,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surfaceContainer,
  },
  optionImagePlaceholder: {
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  optionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  optionName: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  optionBrand: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  optionFit: {
    fontSize: 10,
    fontWeight: '700',
    color: STATUS.good,
    fontFamily: FONT_FAMILIES.label,
    marginTop: 3,
  },
  gradeBadge: {
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  gradeBadgeText: {
    fontWeight: '800',
    fontFamily: FONT_FAMILIES.headline,
  },
  detailCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.md,
    ...SHADOWS.subtle,
  },
  heroImage: {
    width: '100%',
    height: 160,
    borderRadius: RADIUS.md,
    backgroundColor: COLORS.surfaceContainer,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  fitCard: {
    backgroundColor: STATUS.goodBg,
    borderWidth: 1,
    borderColor: STATUS.good,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    gap: 4,
  },
  fitHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 2,
  },
  fitTitle: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
    color: STATUS.good,
    fontFamily: FONT_FAMILIES.headline,
    flex: 1,
  },
  fitScore: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: STATUS.good,
    fontFamily: FONT_FAMILIES.headline,
  },
  fitReason: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.text,
    lineHeight: 18,
    fontFamily: FONT_FAMILIES.body,
  },
  detailLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondary,
    letterSpacing: 1,
    fontFamily: FONT_FAMILIES.label,
  },
  detailName: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    marginTop: 2,
  },
  detailBrand: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  compSection: {
    gap: SPACING.xs,
  },
  compSectionTitle: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
    marginBottom: SPACING.xs,
  },
  compRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
  },
  compLabel: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
    flex: 1,
  },
  compValues: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  compValue: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '600',
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    minWidth: 56,
    textAlign: 'right',
  },
  compValueBetter: {
    color: '#2E7D32',
    fontWeight: '800',
  },
  compVs: {
    fontSize: 10,
    color: COLORS.outline,
    fontFamily: FONT_FAMILIES.label,
  },
  offLink: { alignSelf: 'flex-start' },
  offLinkText: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
  },
  attribution: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.outline,
    textAlign: 'center',
    fontFamily: FONT_FAMILIES.body,
  },
  button: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    maxWidth: 500,
    width: '100%',
    alignSelf: 'center',
    ...SHADOWS.subtle,
    marginTop: SPACING.sm,
  },
  buttonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
