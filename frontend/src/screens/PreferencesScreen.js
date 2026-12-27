import { useEffect, useState } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  ActivityIndicator,
} from 'react-native';

import { getPreferences, savePreferences } from '../services/api';
import { useI18n } from '../i18n';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, VIBRANT } from '../constants/theme';

const QUICK_ADD_FAVORITES = ['Avocado', 'Spinach', 'Wild Salmon', 'Blueberries', 'Quinoa', 'Sweet Potato'];

function FoodListEditor({ title, hint, foods, onAdd, onRemove, accent, accentBg, placeholder, quickAdd }) {
  const { t } = useI18n();
  const [text, setText] = useState('');

  function add(value) {
    const v = (value ?? text).trim();
    if (!v) return;
    onAdd(v);
    setText('');
  }

  const availableQuickAdd = (quickAdd || []).filter((f) => !foods.includes(f));

  return (
    <View style={styles.editorCard}>
      <View style={styles.editorHeaderRow}>
        <Text style={styles.editorTitle}>{title}</Text>
        <View style={[styles.countBadge, { backgroundColor: accentBg }]}>
          <Text style={[styles.countBadgeText, { color: accent }]}>{t('pref_active', { count: foods.length })}</Text>
        </View>
      </View>
      <Text style={styles.editorHint}>{hint}</Text>

      <View style={styles.inputRow}>
        <TextInput
          style={styles.editorInput}
          value={text}
          onChangeText={setText}
          placeholder={placeholder}
          placeholderTextColor={COLORS.outline}
          onSubmitEditing={(e) => {
            if (e.nativeEvent?.isComposing || e.nativeEvent?.keyCode === 229) return;
            add();
          }}
          returnKeyType="done"
        />
        <TouchableOpacity style={[styles.addButton, { backgroundColor: accent }]} onPress={() => add()} accessibilityRole="button">
          <Text style={styles.addButtonText}>{t('common_add')}</Text>
        </TouchableOpacity>
      </View>

      {availableQuickAdd.length > 0 ? (
        <View style={styles.quickAddRow}>
          <Text style={styles.quickAddLabel}>{t('pref_quickAdd')}</Text>
          {availableQuickAdd.slice(0, 4).map((f) => (
            <TouchableOpacity key={f} onPress={() => add(f)} accessibilityRole="button">
              <Text style={[styles.quickAddItem, { color: accent }]}>+ {f}</Text>
            </TouchableOpacity>
          ))}
        </View>
      ) : null}

      <View style={styles.chips}>
        {foods.length === 0 ? (
          <Text style={styles.empty}>{t('pref_noneAdded')}</Text>
        ) : (
          foods.map((f) => (
            <TouchableOpacity
              key={f}
              onPress={() => onRemove(f)}
              style={[styles.foodChip, { backgroundColor: accentBg, borderColor: accent }]}
              accessibilityRole="button"
            >
              <Text style={[styles.foodChipText, { color: accent }]}>{f}</Text>
              <Text style={[styles.foodChipRemove, { color: accent }]}>×</Text>
            </TouchableOpacity>
          ))
        )}
      </View>
    </View>
  );
}

export default function PreferencesScreen() {
  const { t } = useI18n();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [offline, setOffline] = useState(false);
  const [saved, setSaved] = useState(false);

  const [favouriteFoods, setFavouriteFoods] = useState([]);
  const [dislikedFoods, setDislikedFoods] = useState([]);
  const [recentlyScanned, setRecentlyScanned] = useState([]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      try {
        const data = await getPreferences();
        if (!mounted || !data) return;
        if (Array.isArray(data.favouriteFoods)) setFavouriteFoods(data.favouriteFoods);
        if (Array.isArray(data.dislikedFoods)) setDislikedFoods(data.dislikedFoods);
        if (Array.isArray(data.recentlyScanned)) setRecentlyScanned(data.recentlyScanned);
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

  async function handleSave() {
    setSaved(false);
    setSaving(true);
    try {
      await savePreferences({ favouriteFoods, dislikedFoods });
      setSaved(true);
      setOffline(false);
    } catch {
      setOffline(true);
    } finally {
      setSaving(false);
    }
  }

  function quickActionFromRecent(item, action) {
    const name = item.name ?? String(item);
    if (action === 'favorite') {
      setFavouriteFoods((prev) => (prev.includes(name) ? prev : [...prev, name]));
    } else if (action === 'dislike') {
      setDislikedFoods((prev) => (prev.includes(name) ? prev : [...prev, name]));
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
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      {offline ? (
        <View style={styles.banner}>
          <Text style={styles.bannerText}>{t('pref_offline')}</Text>
        </View>
      ) : null}
      {saved ? (
        <View style={styles.bannerOk}>
          <Text style={styles.bannerOkText}>{t('pref_saved')}</Text>
        </View>
      ) : null}

      <Text style={styles.pageTitle}>{t('pref_title')}</Text>
      <Text style={styles.pageSubtitle}>{t('pref_subtitle')}</Text>

      <FoodListEditor
        title={t('pref_favTitle')}
        hint={t('pref_favHint')}
        foods={favouriteFoods}
        accent={VIBRANT.sage}
        accentBg={VIBRANT.sageLight}
        placeholder={t('pref_favPlaceholder')}
        quickAdd={QUICK_ADD_FAVORITES}
        onAdd={(f) => setFavouriteFoods((prev) => (prev.includes(f) ? prev : [...prev, f]))}
        onRemove={(f) => setFavouriteFoods((prev) => prev.filter((x) => x !== f))}
      />

      <FoodListEditor
        title={t('pref_dislikeTitle')}
        hint={t('pref_dislikeHint')}
        foods={dislikedFoods}
        accent={VIBRANT.berry}
        accentBg={VIBRANT.berryLight}
        placeholder={t('pref_dislikePlaceholder')}
        onAdd={(f) => setDislikedFoods((prev) => (prev.includes(f) ? prev : [...prev, f]))}
        onRemove={(f) => setDislikedFoods((prev) => prev.filter((x) => x !== f))}
      />

      <View style={styles.safetyNote}>
        <Text style={styles.safetyNoteText}>
          {t('pref_safetyNote1')}{' '}
          <Text style={styles.safetyNoteLink}>{t('pref_safetyLink')}</Text>{' '}
          {t('pref_safetyNote2')}
        </Text>
      </View>

      {/* Recently scanned (read-only, from backend) */}
      <View style={styles.recentCard}>
        <View style={styles.recentHeaderRow}>
          <Text style={styles.recentTitle}>{t('pref_recentTitle')}</Text>
          {recentlyScanned.length > 0 ? (
            <Text style={styles.recentCount}>{t('pref_recentCount', { count: recentlyScanned.length })}</Text>
          ) : null}
        </View>
        {recentlyScanned.length === 0 ? (
          <Text style={styles.recentEmpty}>{t('pref_recentEmpty')}</Text>
        ) : (
          recentlyScanned.map((item, i) => {
            const name = item.name ?? String(item);
            const isFav = favouriteFoods.includes(name);
            const isDisliked = dislikedFoods.includes(name);
            return (
              <View key={`${name}-${i}`} style={styles.recentRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.recentName}>{name}</Text>
                  {item.scannedAt ? (
                    <Text style={styles.recentDate}>
                      {t('pref_scannedOn', { date: new Date(item.scannedAt).toLocaleDateString() })}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.recentActions}>
                  <TouchableOpacity
                    onPress={() => quickActionFromRecent(item, 'favorite')}
                    disabled={isFav}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.recentActionText, { color: isFav ? COLORS.outline : VIBRANT.sage }]}>
                      {isFav ? t('pref_favorited') : t('pref_favorite')}
                    </Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => quickActionFromRecent(item, 'dislike')}
                    disabled={isDisliked}
                    accessibilityRole="button"
                  >
                    <Text style={[styles.recentActionText, { color: isDisliked ? COLORS.outline : VIBRANT.berry }]}>
                      {isDisliked ? t('pref_avoided') : t('pref_avoid')}
                    </Text>
                  </TouchableOpacity>
                </View>
              </View>
            );
          })
        )}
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
          <Text style={styles.saveButtonText}>{t('pref_save')}</Text>
        )}
      </TouchableOpacity>
    </ScrollView>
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
    paddingBottom: SPACING.xl,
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
    backgroundColor: VIBRANT.sageLight,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
  },
  bannerOkText: {
    color: VIBRANT.sageDark,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.body,
  },

  // Food list editor cards
  editorCard: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.sm,
    ...SHADOWS.subtle,
  },
  editorHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  editorTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  countBadge: {
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
  },
  countBadgeText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  editorHint: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    lineHeight: 17,
    fontFamily: FONT_FAMILIES.body,
  },
  inputRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  editorInput: {
    flex: 1,
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  addButton: {
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.lg,
    justifyContent: 'center',
  },
  addButtonText: {
    color: COLORS.white,
    fontWeight: '700',
    fontSize: FONT_SIZES.sm,
    fontFamily: FONT_FAMILIES.label,
  },
  quickAddRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    alignItems: 'center',
  },
  quickAddLabel: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  quickAddItem: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  empty: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontStyle: 'italic',
    fontFamily: FONT_FAMILIES.body,
  },
  foodChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 6,
  },
  foodChipText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  foodChipRemove: {
    fontSize: FONT_SIZES.sm,
    fontWeight: '800',
  },

  safetyNote: {
    backgroundColor: VIBRANT.goldLight,
    borderRadius: RADIUS.md,
    borderWidth: 1,
    borderColor: VIBRANT.gold,
    padding: SPACING.md,
  },
  safetyNoteText: {
    fontSize: FONT_SIZES.xs,
    color: VIBRANT.goldDark,
    lineHeight: 18,
    fontFamily: FONT_FAMILIES.body,
  },
  safetyNoteLink: {
    fontWeight: '800',
  },

  recentCard: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    gap: SPACING.sm,
    ...SHADOWS.subtle,
  },
  recentHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: SPACING.xs,
  },
  recentTitle: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },
  recentCount: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },
  recentEmpty: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontStyle: 'italic',
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },
  recentRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
    paddingTop: SPACING.sm,
    gap: SPACING.sm,
  },
  recentName: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    fontWeight: '600',
    fontFamily: FONT_FAMILIES.body,
  },
  recentDate: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
  },
  recentActions: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  recentActionText: {
    fontSize: 11,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },

  saveButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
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
});
