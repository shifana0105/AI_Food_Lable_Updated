import { useState, useRef, useEffect } from 'react';
import {
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  ScrollView,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS, SPACING, RADIUS, FONT_SIZES, FONT_FAMILIES, SHADOWS } from '../constants/theme';
import { sendChatMessage } from '../services/api';

const QUICK_PROMPTS = ['PCOS/PCOD meals', 'Period nutrition', 'Build muscle', 'Weight loss', 'Compare brands'];

export default function ChatScreen({ navigation }) {
  const [messages, setMessages] = useState([
    {
      id: '1',
      text: "Hi! I'm NutriBot, your AI nutrition assistant. Ask me anything about food, nutrition, or health advice tailored to your profile!",
      isUser: false,
    },
  ]);
  const [inputText, setInputText] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const [error, setError] = useState('');
  const scrollViewRef = useRef(null);
  const insets = useSafeAreaInsets();

  useEffect(() => {
    scrollToBottom();
  }, [messages]);

  const scrollToBottom = () => {
    setTimeout(() => {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }, 100);
  };

  const sendMessage = async (prompt = inputText) => {
    const text = prompt.trim();
    if (!text || isTyping) return;

    setError('');
    const userMessage = { id: Date.now().toString(), text, isUser: true };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setInputText('');
    setIsTyping(true);

    try {
      // The initial canned greeting isn't a real turn — only actual
      // exchanges are sent as conversation history.
      const history = nextMessages
        .slice(1)
        .map((m) => ({ role: m.isUser ? 'user' : 'assistant', text: m.text }));

      // No productContext here — this is the general assistant tab, not
      // scoped to a specific scan (see ProductChat, embedded on the
      // Result screen, for product-specific conversations).
      const reply = await sendChatMessage(text, history.slice(0, -1), null);

      setMessages((prev) => [...prev, { id: (Date.now() + 1).toString(), text: reply, isUser: false }]);
    } catch (e) {
      setError(e.message || "NutriBot couldn't respond. Please try again.");
    } finally {
      setIsTyping(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
    >
      <View style={styles.flex}>
        {/* Header */}
        <View style={[styles.header, { paddingTop: insets.top + SPACING.md }]}>
          <Text style={styles.headerTitle}>AI Nutrition Assistant</Text>
          <Text style={styles.headerSubtitle}>Wellness - goals - product choices</Text>
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.quickPromptScroller}
          contentContainerStyle={styles.quickPrompts}
        >
          {QUICK_PROMPTS.map((prompt) => (
            <TouchableOpacity key={prompt} style={styles.quickPrompt} onPress={() => sendMessage(prompt)} accessibilityRole="button">
              <Text style={styles.quickPromptText}>{prompt}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        {/* Messages */}
        <ScrollView
          ref={scrollViewRef}
          style={styles.messagesContainer}
          contentContainerStyle={styles.messagesContent}
        >
          {messages.map((message) => (
            <View
              key={message.id}
              style={[
                styles.messageBubble,
                message.isUser ? styles.userBubble : styles.aiBubble,
              ]}
            >
              <Text
                style={[
                  styles.messageText,
                  message.isUser ? styles.userText : styles.aiText,
                ]}
              >
                {message.text}
              </Text>
            </View>
          ))}
          {isTyping && (
            <View style={[styles.messageBubble, styles.aiBubble]}>
              <ActivityIndicator size="small" color={COLORS.secondary} />
            </View>
          )}
        </ScrollView>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        {/* Input */}
        <View style={[styles.inputContainer, { marginBottom: Math.max(insets.bottom, 92), paddingBottom: SPACING.md }]}>
          <Text style={styles.composerLabel}>Message your nutrition coach</Text>
          <TextInput
            style={styles.input}
            placeholder="Ask about nutrition, food, or health..."
            placeholderTextColor={COLORS.textMuted}
            value={inputText}
            onChangeText={setInputText}
            multiline
            maxLength={500}
            onSubmitEditing={() => sendMessage()}
          />
          <TouchableOpacity
            style={[styles.sendButton, !inputText.trim() && styles.sendButtonDisabled]}
            onPress={() => sendMessage()}
            disabled={!inputText.trim()}
            accessibilityRole="button"
          >
            <Text style={styles.sendButtonText}>Send</Text>
          </TouchableOpacity>
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: COLORS.background },
  header: {
    backgroundColor: COLORS.primary,
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.lg,
    borderBottomLeftRadius: RADIUS.xl,
    borderBottomRightRadius: RADIUS.xl,
    shadowColor: COLORS.primary,
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.15,
    shadowRadius: 12,
    elevation: 5,
  },
  headerTitle: {
    fontSize: FONT_SIZES.xl,
    fontWeight: '800',
    color: COLORS.white,
    fontFamily: FONT_FAMILIES.headline,
  },
  headerSubtitle: {
    fontSize: FONT_SIZES.sm,
    color: COLORS.secondaryFixed,
    marginTop: 4,
    fontFamily: FONT_FAMILIES.body,
  },
  messagesContainer: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  quickPromptScroller: { flexGrow: 0, flexShrink: 0, maxHeight: 56, backgroundColor: COLORS.surfaceContainer },
  quickPrompts: { alignItems: 'center', paddingHorizontal: SPACING.md, paddingVertical: SPACING.sm, gap: SPACING.sm },
  quickPrompt: { alignSelf: 'center', height: 36, justifyContent: 'center', backgroundColor: COLORS.surfaceContainerLow, borderColor: COLORS.border, borderWidth: 1, borderRadius: RADIUS.full, paddingHorizontal: SPACING.md },
  quickPromptText: { color: COLORS.primaryLight, fontSize: FONT_SIZES.xs, fontWeight: '800', fontFamily: FONT_FAMILIES.label },
  messagesContent: {
    padding: SPACING.lg,
    gap: SPACING.md,
    paddingBottom: 20,
  },
  messageBubble: {
    maxWidth: '80%',
    padding: SPACING.md,
    borderRadius: RADIUS.lg,
  },
  userBubble: {
    backgroundColor: COLORS.secondary,
    alignSelf: 'flex-end',
    borderBottomRightRadius: RADIUS.sm,
  },
  aiBubble: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderWidth: 1,
    borderColor: COLORS.borderLight,
    alignSelf: 'flex-start',
    borderBottomLeftRadius: RADIUS.sm,
  },
  messageText: {
    fontSize: FONT_SIZES.sm,
    lineHeight: 22,
    fontFamily: FONT_FAMILIES.body,
  },
  userText: {
    color: COLORS.white,
  },
  aiText: {
    color: COLORS.text,
  },
  errorText: {
    color: COLORS.error,
    fontSize: FONT_SIZES.xs,
    fontFamily: FONT_FAMILIES.body,
    paddingHorizontal: SPACING.lg,
    paddingBottom: SPACING.xs,
  },
  inputContainer: {
    backgroundColor: COLORS.surfaceContainerLow,
    borderTopWidth: 1,
    borderTopColor: COLORS.borderLight,
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.md,
    flexDirection: 'row',
    gap: SPACING.md,
    alignItems: 'flex-end',
    borderTopLeftRadius: RADIUS.lg,
    borderTopRightRadius: RADIUS.lg,
    shadowColor: '#3C2A21',
    shadowOffset: { width: 0, height: -4 },
    shadowOpacity: 0.08,
    shadowRadius: 12,
  },
  composerLabel: { position: 'absolute', top: -20, left: SPACING.lg, color: COLORS.textMuted, fontSize: FONT_SIZES.xs, fontWeight: '700', fontFamily: FONT_FAMILIES.label },
  input: {
    flex: 1,
    backgroundColor: COLORS.surfaceContainer,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADIUS.lg,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    fontSize: FONT_SIZES.sm,
    color: COLORS.text,
    maxHeight: 100,
    minHeight: 44,
    maxWidth: 500,
    fontFamily: FONT_FAMILIES.body,
  },
  sendButton: {
    backgroundColor: COLORS.secondary,
    borderRadius: RADIUS.lg,
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    minHeight: 44,
    justifyContent: 'center',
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
