import { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ActivityIndicator,
  Platform,
} from 'react-native';
import * as Speech from 'expo-speech';

import { sendChatMessage } from '../services/api';
import { useI18n } from '../i18n';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS, VIBRANT } from '../constants/theme';

// Voice input (speech-to-text) is only wired up on web, via the
// browser's built-in Web Speech API. On native (Expo Go), a real
// speech-to-text engine requires a custom development build — Expo Go
// itself has no built-in STT, and adding one would mean asking you to
// rebuild the app outside Expo Go entirely. Rather than ship a feature
// that silently doesn't work on your phone, the mic button is simply
// hidden there; typing still works everywhere. Voice OUTPUT (NutriBot
// reading its replies aloud) uses expo-speech, which *is* built into
// Expo Go on every platform, so that works everywhere.
// Speech recognition locales for the six interface languages, so
// voice input listens in the language the user picked.
const VOICE_LANGUAGES = {
  en: 'en-US',
  ta: 'ta-IN',
  hi: 'hi-IN',
  ml: 'ml-IN',
  te: 'te-IN',
  kn: 'kn-IN',
};

function getWebSpeechRecognition() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

export default function ProductChat({ productContext = null, title = null }) {
  const { t, language } = useI18n();
  const chatTitle = title || t('chat_askNutriBot');
  const introText = productContext
    ? t('chat_introProduct', { name: productContext.name || t('chat_thisProduct') })
    : t('chat_introGeneral');

  const [messages, setMessages] = useState([{ role: 'assistant', text: introText }]);
  const [inputText, setInputText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [speakingIndex, setSpeakingIndex] = useState(null);
  const [autoSpeak, setAutoSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef(null);

  const SpeechRecognitionCtor = getWebSpeechRecognition();
  const voiceInputAvailable = !!SpeechRecognitionCtor;

  useEffect(() => {
    return () => {
      Speech.stop();
      recognitionRef.current?.stop?.();
    };
  }, []);

  function speak(text, index) {
    Speech.stop();
    setSpeakingIndex(index);
    Speech.speak(text, {
      rate: 0.98,
      onDone: () => setSpeakingIndex(null),
      onStopped: () => setSpeakingIndex(null),
      onError: () => setSpeakingIndex(null),
    });
  }

  function stopSpeaking() {
    Speech.stop();
    setSpeakingIndex(null);
  }

  function toggleListening() {
    if (!voiceInputAvailable) return;

    if (listening) {
      recognitionRef.current?.stop?.();
      setListening(false);
      return;
    }

    const recognition = new SpeechRecognitionCtor();
    recognition.lang = VOICE_LANGUAGES[language] || 'en-US';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript;
      if (transcript) setInputText((prev) => (prev ? `${prev} ${transcript}` : transcript));
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    setListening(true);
    recognition.start();
  }

  async function handleSend(overrideText) {
    const text = (overrideText ?? inputText).trim();
    if (!text || sending) return;

    setError('');
    const nextMessages = [...messages, { role: 'user', text }];
    setMessages(nextMessages);
    setInputText('');
    setSending(true);

    try {
      // Only real conversation turns are sent as history — the initial
      // canned greeting isn't part of the actual exchange.
      const history = nextMessages.slice(1, -1);
      // NutriBot answers in the language the user picked in the app.
      const reply = await sendChatMessage(text, history, productContext, language);
      const replyIndex = nextMessages.length;
      setMessages((prev) => [...prev, { role: 'assistant', text: reply }]);
      if (autoSpeak) speak(reply, replyIndex);
    } catch (e) {
      setError(t('chat_err'));
    } finally {
      setSending(false);
    }
  }

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={styles.title}>{chatTitle}</Text>
          <Text style={styles.subtitle}>
            {productContext ? t('chat_scopedTo', { name: productContext.name || t('chat_thisScan') }) : t('chat_generalAssistant')}
          </Text>
        </View>
        <TouchableOpacity
          onPress={() => setAutoSpeak((v) => !v)}
          style={[styles.autoSpeakToggle, autoSpeak && styles.autoSpeakToggleActive]}
          accessibilityRole="button"
        >
          <Text style={[styles.autoSpeakToggleText, autoSpeak && styles.autoSpeakToggleTextActive]}>
            {autoSpeak ? t('chat_voiceOn') : t('chat_voiceOff')}
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.messages}>
        {messages.map((m, i) => (
          <View key={i} style={[styles.bubble, m.role === 'user' ? styles.userBubble : styles.aiBubble]}>
            <Text style={[styles.bubbleText, m.role === 'user' && styles.userBubbleText]}>{m.text}</Text>
            {m.role === 'assistant' ? (
              <TouchableOpacity
                onPress={() => (speakingIndex === i ? stopSpeaking() : speak(m.text, i))}
                style={styles.speakButton}
                accessibilityRole="button"
              >
                <Text style={styles.speakButtonText}>{speakingIndex === i ? t('common_stop') : t('common_listen')}</Text>
              </TouchableOpacity>
            ) : null}
          </View>
        ))}
        {sending ? (
          <View style={[styles.bubble, styles.aiBubble]}>
            <ActivityIndicator size="small" color={COLORS.secondary} />
          </View>
        ) : null}
      </View>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.composer}>
        <TextInput
          style={styles.input}
          value={inputText}
          onChangeText={setInputText}
          placeholder={
            productContext
              ? t('chat_placeholderProduct', { name: productContext.name || t('chat_thisProduct') })
              : t('chat_placeholderGeneral')
          }
          placeholderTextColor={COLORS.outline}
          multiline
          maxLength={1000}
          onSubmitEditing={() => handleSend()}
        />
        {voiceInputAvailable ? (
          <TouchableOpacity
            onPress={toggleListening}
            style={[styles.micButton, listening && styles.micButtonActive]}
            accessibilityRole="button"
          >
            <Text style={[styles.micButtonText, listening && styles.micButtonTextActive]}>
              {listening ? t('chat_listening') : t('common_speak')}
            </Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          onPress={() => handleSend()}
          disabled={!inputText.trim() || sending}
          style={[styles.sendButton, (!inputText.trim() || sending) && styles.sendButtonDisabled]}
          accessibilityRole="button"
        >
          <Text style={styles.sendButtonText}>{t('common_send')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    borderTopColor: VIBRANT.teal,
    borderTopWidth: 3,
    borderRadius: RADIUS.lg,
    padding: SPACING.md,
    gap: SPACING.sm,
    ...SHADOWS.subtle,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  title: {
    fontSize: FONT_SIZES.md,
    fontWeight: '800',
    color: VIBRANT.tealDark,
    fontFamily: FONT_FAMILIES.headline,
  },
  subtitle: {
    fontSize: FONT_SIZES.xs,
    color: COLORS.textMuted,
    fontFamily: FONT_FAMILIES.body,
    marginTop: 2,
  },
  autoSpeakToggle: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.full,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 6,
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  autoSpeakToggleActive: {
    backgroundColor: COLORS.secondary,
    borderColor: COLORS.secondary,
  },
  autoSpeakToggleText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  autoSpeakToggleTextActive: {
    color: COLORS.white,
  },
  messages: {
    gap: SPACING.sm,
    maxHeight: 360,
  },
  bubble: {
    maxWidth: '85%',
    padding: SPACING.sm,
    borderRadius: RADIUS.md,
    gap: 6,
  },
  userBubble: {
    backgroundColor: COLORS.secondary,
    alignSelf: 'flex-end',
    borderBottomRightRadius: 4,
  },
  aiBubble: {
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    alignSelf: 'flex-start',
    borderBottomLeftRadius: 4,
  },
  bubbleText: {
    fontSize: FONT_SIZES.sm,
    lineHeight: 20,
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.body,
  },
  userBubbleText: {
    color: COLORS.white,
  },
  speakButton: {
    alignSelf: 'flex-start',
  },
  speakButtonText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.secondary,
    fontFamily: FONT_FAMILIES.label,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  error: {
    color: COLORS.error,
    fontSize: FONT_SIZES.xs,
    fontFamily: FONT_FAMILIES.body,
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: SPACING.xs,
  },
  input: {
    flex: 1,
    backgroundColor: COLORS.surfaceContainerLowest,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 10,
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    maxHeight: 90,
    minHeight: 40,
    fontFamily: FONT_FAMILIES.body,
  },
  micButton: {
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 10,
    backgroundColor: COLORS.surfaceContainerLowest,
  },
  micButtonActive: {
    backgroundColor: COLORS.error,
    borderColor: COLORS.error,
  },
  micButtonText: {
    fontSize: FONT_SIZES.xs,
    fontWeight: '700',
    color: COLORS.text,
    fontFamily: FONT_FAMILIES.label,
  },
  micButtonTextActive: {
    color: COLORS.white,
  },
  sendButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.md,
    paddingHorizontal: SPACING.md,
    paddingVertical: 10,
    ...SHADOWS.subtle,
  },
  sendButtonDisabled: {
    opacity: 0.5,
  },
  sendButtonText: {
    color: COLORS.white,
    fontSize: FONT_SIZES.sm,
    fontWeight: '700',
    fontFamily: FONT_FAMILIES.label,
  },
});
