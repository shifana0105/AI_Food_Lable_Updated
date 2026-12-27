import { useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  Image,
  ActivityIndicator,
  ScrollView,
  Platform,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';

import { uploadFoodLabel } from '../services/api';
import { useI18n } from '../i18n';
import WebCameraModal from '../components/WebCameraModal';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';

export default function ScanScreen({ navigation }) {
  const { t } = useI18n();
  const [image, setImage] = useState(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const [webCameraVisible, setWebCameraVisible] = useState(false);

  async function pickFromGallery() {
    setError('');

    try {
      const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        setError(t(permission.canAskAgain ? 'scan_errPhotoPermAsk' : 'scan_errPhotoPerm'));
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.8,
      });

      if (!result.canceled && result.assets?.length) {
        setImage(result.assets[0]);
      }
    } catch (e) {
      setError(t('scan_errOpenLibrary'));
    }
  }

  async function captureWithCamera() {
    setError('');

    // Web has no native camera picker (expo-image-picker's
    // launchCameraAsync isn't implemented there) — open a real live
    // camera view instead of silently falling back to a file picker.
    if (Platform.OS === 'web') {
      setWebCameraVisible(true);
      return;
    }

    try {
      const cameraPermission = await ImagePicker.requestCameraPermissionsAsync();
      if (!cameraPermission.granted) {
        setError(t(cameraPermission.canAskAgain ? 'scan_errCameraPermAsk' : 'scan_errCameraPerm'));
        return;
      }

      // Required alongside camera permission on Android and iOS 10 — the
      // captured photo is briefly written through the media library, so
      // without this launchCameraAsync can silently fail to open (a
      // documented expo-image-picker requirement, not optional here).
      const libraryPermission = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!libraryPermission.granted) {
        setError(t(libraryPermission.canAskAgain ? 'scan_errLibraryPermAsk' : 'scan_errLibraryPerm'));
        return;
      }

      const result = await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.8,
      });

      if (!result.canceled && result.assets?.length) {
        setImage(result.assets[0]);
      }
    } catch (e) {
      setError(t('scan_errOpenCamera'));
    }
  }

  function handleWebCapture(asset) {
    setImage(asset);
    setWebCameraVisible(false);
  }

  async function handleUpload() {
    if (!image) return;

    setError('');
    setUploading(true);

    try {
      const data = await uploadFoodLabel(image);

      navigation.navigate("Result", {
          rawText: data?.ocr?.clean_text || data?.ocr?.raw_text || "",
          imageUri: image.uri,
          result: data,
      });

    } catch (e) {
      setError(
        e.message === "Failed to fetch" ||
        e.message === "Network request failed"
          ? t('scan_errBackend')
          : t('scan_errUpload')
      );
    } finally {
      setUploading(false);
    }
  }

  return (
    <ScrollView style={styles.flex} contentContainerStyle={styles.container}>
      <Text style={styles.heading}>{t('scan_heading')}</Text>
      <Text style={styles.subheading}>{t('scan_subheading')}</Text>

      <View style={styles.previewBox}>
        {image ? (
          <Image
            source={{ uri: image.uri }}
            style={styles.previewImage}
            resizeMode="contain"
          />
        ) : (
          <View style={styles.previewPlaceholder}>
            <View style={styles.uploadIconCircle}>
              <View style={styles.uploadIconArrow} />
              <View style={styles.uploadIconBase} />
            </View>
            <Text style={styles.placeholderTitle}>{t('scan_dropTitle')}</Text>
            <Text style={styles.placeholderText}>{t('scan_dropText')}</Text>
          </View>
        )}
      </View>

      <View style={styles.buttonRow}>
        <TouchableOpacity
          style={styles.sourceButton}
          onPress={captureWithCamera}
        >
          <Text style={styles.sourceButtonText}>{t('scan_useCamera')}</Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={styles.sourceButton}
          onPress={pickFromGallery}
        >
          <Text style={styles.sourceButtonText}>{t('scan_fromGallery')}</Text>
        </TouchableOpacity>
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <TouchableOpacity
        style={[
          styles.uploadButton,
          (!image || uploading) && styles.uploadButtonDisabled,
        ]}
        onPress={handleUpload}
        disabled={!image || uploading}
      >
        {uploading ? (
          <View style={styles.uploadingRow}>
            <ActivityIndicator color={COLORS.white} />
            <Text style={styles.uploadButtonText}>{t('scan_extracting')}</Text>
          </View>
        ) : (
          <Text style={styles.uploadButtonText}>{t('scan_analyze')}</Text>
        )}
      </TouchableOpacity>

      {image ? (
        <TouchableOpacity onPress={() => setImage(null)}>
          <Text style={styles.clearText}>{t('scan_chooseDifferent')}</Text>
        </TouchableOpacity>
      ) : null}

      <WebCameraModal
        visible={webCameraVisible}
        onClose={() => setWebCameraVisible(false)}
        onCapture={handleWebCapture}
      />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  container: {
    padding: SPACING.lg,
    gap: SPACING.md,
    paddingBottom: 80,
    maxWidth: 600,
    width: '100%',
    alignSelf: 'center',
  },

  heading: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },

  subheading: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },

  previewBox: {
    height: 280,
    backgroundColor: COLORS.surfaceContainerLow,
    borderRadius: RADIUS.lg,
    borderWidth: 2,
    borderStyle: 'dashed',
    borderColor: COLORS.border,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },

  previewImage: {
    width: '100%',
    height: '100%',
  },

  previewPlaceholder: {
    alignItems: 'center',
    gap: SPACING.xs,
  },

  uploadIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: COLORS.secondaryFixed,
    borderWidth: 2,
    borderColor: COLORS.secondary,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: SPACING.sm,
  },
  uploadIconArrow: {
    width: 2,
    height: 20,
    backgroundColor: COLORS.secondary,
    borderRadius: 1,
  },
  uploadIconBase: {
    position: 'absolute',
    bottom: 16,
    width: 24,
    height: 2,
    backgroundColor: COLORS.secondary,
    borderRadius: 1,
  },

  placeholderTitle: {
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
  },

  placeholderText: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
  },

  buttonRow: {
    flexDirection: 'row',
    gap: SPACING.md,
  },

  sourceButton: {
    flex: 1,
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 12,
    alignItems: 'center',
    minWidth: 140,
  },

  sourceButtonText: {
    color: COLORS.secondary,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },

  error: {
    color: COLORS.error,
    fontSize: FONT_SIZES.sm,
    lineHeight: 20,
    fontFamily: FONT_FAMILIES.body,
  },

  uploadButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 14,
    alignItems: 'center',
    maxWidth: 500,
    width: '100%',
    alignSelf: 'center',
    ...SHADOWS.subtle,
  },

  uploadButtonDisabled: {
    opacity: 0.5,
  },

  uploadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },

  uploadButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.md,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },

  clearText: {
    color: COLORS.textMuted,
    fontSize: FONT_SIZES.sm,
    textAlign: 'center',
    textDecorationLine: 'underline',
    fontFamily: FONT_FAMILIES.body,
  },
});
