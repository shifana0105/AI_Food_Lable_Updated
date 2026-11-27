import { useEffect, useRef, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, Modal, Platform } from 'react-native';

import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';

/**
 * A real, live camera capture flow for the web platform.
 *
 * Why this exists: expo-image-picker's launchCameraAsync has no web
 * implementation, so the app previously fell back to the same file
 * picker used for "From Gallery" — meaning "Use Camera" on web quietly
 * opened a file browser instead of an actual camera. This component
 * uses the browser's native getUserMedia API to show a real live
 * camera feed with a capture button, so "Use Camera" does what it says
 * on web too (desktop or laptop webcam, or a phone's browser camera).
 *
 * Native (iOS/Android via Expo Go or a dev client) never renders this
 * — it keeps using expo-image-picker's real native camera, which
 * already works correctly there.
 */
export default function WebCameraModal({ visible, onClose, onCapture }) {
  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!visible || Platform.OS !== 'web') return;

    let cancelled = false;
    setError('');
    setReady(false);

    async function startCamera() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          setError('Your browser does not support camera access. Try "From Gallery" instead, or use a modern browser like Chrome or Edge.');
          return;
        }
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          setReady(true);
        }
      } catch (e) {
        if (e?.name === 'NotAllowedError') {
          setError('Camera permission was denied. Allow camera access in your browser\'s address-bar settings and try again.');
        } else if (e?.name === 'NotFoundError') {
          setError('No camera was found on this device.');
        } else {
          setError(e?.message || 'Could not access the camera.');
        }
      }
    }

    startCamera();

    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    };
  }, [visible]);

  function handleCapture() {
    const video = videoRef.current;
    if (!video || !ready) return;

    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

    canvas.toBlob(
      (blob) => {
        if (!blob) return;
        const uri = URL.createObjectURL(blob);
        onCapture({
          uri,
          width: canvas.width,
          height: canvas.height,
          fileName: `web-capture-${Date.now()}.jpg`,
          mimeType: 'image/jpeg',
          // uploadFoodLabel() (services/api.js) expects a `file` field
          // on web assets — matching the shape expo-image-picker's own
          // web results already use, so this plugs into the exact same
          // upload path with no special-casing needed there.
          file: blob,
        });
      },
      'image/jpeg',
      0.9
    );
  }

  if (Platform.OS !== 'web') return null;

  return (
    <Modal visible={visible} animationType="fade" transparent onRequestClose={onClose}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <Text style={styles.title}>Position the label in frame</Text>

          {error ? (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : (
            <View style={styles.videoWrap}>
              {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                style={{ width: '100%', height: '100%', objectFit: 'cover', borderRadius: RADIUS.md }}
              />
            </View>
          )}

          <View style={styles.actions}>
            <TouchableOpacity style={styles.cancelButton} onPress={onClose} accessibilityRole="button">
              <Text style={styles.cancelButtonText}>Cancel</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.captureButton, !ready && styles.captureButtonDisabled]}
              onPress={handleCapture}
              disabled={!ready}
              accessibilityRole="button"
            >
              <Text style={styles.captureButtonText}>Capture</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(28,28,24,0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: SPACING.lg,
  },
  card: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderRadius: RADIUS.lg,
    padding: SPACING.lg,
    maxWidth: 520,
    width: '100%',
    gap: SPACING.md,
    ...SHADOWS.editorial,
  },
  title: {
    fontSize: FONT_SIZES.lg,
    fontWeight: '800',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.headline,
    textAlign: 'center',
  },
  videoWrap: {
    width: '100%',
    aspectRatio: 4 / 3,
    borderRadius: RADIUS.md,
    overflow: 'hidden',
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
  },
  errorBox: {
    backgroundColor: COLORS.errorContainer,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    borderWidth: 1,
    borderColor: COLORS.error,
  },
  errorText: {
    color: COLORS.onErrorContainer,
    fontSize: FONT_SIZES.sm,
    fontFamily: FONT_FAMILIES.body,
    lineHeight: 20,
  },
  actions: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  cancelButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.full,
    paddingVertical: 12,
    alignItems: 'center',
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  cancelButtonText: {
    color: COLORS.text,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
  captureButton: {
    flex: 2,
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.full,
    paddingVertical: 12,
    alignItems: 'center',
    ...SHADOWS.subtle,
  },
  captureButtonDisabled: {
    opacity: 0.5,
  },
  captureButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
