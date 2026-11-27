// Central design tokens for the app.
// Palette: Organic Precision - espresso, oak, cream, sage.
export const COLORS = {
  primary: '#25160E',
  primaryDark: '#3C2A21',
  primaryLight: '#574238',
  primaryContainer: '#3C2A21',
  onPrimary: '#FFFFFF',
  onPrimaryContainer: '#AA9084',
  primaryFixed: '#FBDCCE',
  primaryFixedDim: '#DEC1B3',
  onPrimaryFixed: '#281810',
  onPrimaryFixedVariant: '#574238',
  inversePrimary: '#DEC1B3',
  inverseSurface: '#31312C',
  inverseOnSurface: '#F3F0EA',

  secondary: '#7D562D',
  secondaryContainer: '#FFCA98',
  secondaryFixed: '#FFDCBD',
  secondaryFixedDim: '#F0BD8B',
  onSecondary: '#FFFFFF',
  onSecondaryContainer: '#7A532A',
  onSecondaryFixed: '#2C1600',
  onSecondaryFixedVariant: '#623F18',

  tertiary: '#171B06',
  tertiaryContainer: '#2C3018',
  tertiaryFixed: '#E1E6C2',
  tertiaryFixedDim: '#C5C9A7',
  onTertiary: '#FFFFFF',
  onTertiaryContainer: '#949879',
  onTertiaryFixed: '#1A1D07',
  onTertiaryFixedVariant: '#45492F',

  background: '#FCF9F2',
  surface: '#FCF9F2',
  surfaceContainer: '#F0EEE7',
  surfaceContainerLow: '#F6F3EC',
  surfaceContainerHigh: '#EBE8E1',
  surfaceContainerHighest: '#E5E2DB',
  surfaceVariant: '#E5E2DB',
  surfaceBright: '#FCF9F2',
  surfaceDim: '#DCDAD3',
  surfaceContainerLowest: '#FFFFFF',

  onBackground: '#1C1C18',
  onSurface: '#1C1C18',
  onSurfaceVariant: '#4F4540',

  outline: '#81756F',
  outlineVariant: '#D2C3BD',

  error: '#BA1A1A',
  errorContainer: '#FFDAD6',
  onError: '#FFFFFF',
  onErrorContainer: '#93000A',

  white: '#FFFFFF',
  text: '#1C1C18',
  textMuted: '#4F4540',
  textSecondary: '#4F4540',
  border: '#D2C3BD',
  borderLight: '#E5E2DB',
  accent: '#7D562D',
  accentLight: '#FFCA98',
  danger: '#BA1A1A',

  // Backward compatibility aliases for components still transitioning
  primaryDarkOld: '#67566F',
  primaryLightOld: '#E8DDF0',
  surfaceStrong: '#F6F3EC',
  glass: 'rgba(252,249,242,0.72)',
};

// Vibrant accent palette — layered on top of the earth-tone base above,
// not replacing it. Each color has a real, specific job (not decoration):
// these are the colors that give the app life — badges, highlights,
// data visualization, category markers — while COLORS above stays the
// quiet, disciplined foundation (backgrounds, text, structural chrome).
// Chosen for a food/nutrition context: coral and gold read as appetite/
// warmth, sage as fresh/healthy, teal as trustworthy/clinical, plum as
// a distinct "premium feature" marker that doesn't compete with status
// colors (good/moderate/high already use green/amber/red).
export const VIBRANT = {
  coral: '#E8604C',
  coralDark: '#C74A38',
  coralLight: '#FBD8D0',
  gold: '#E8A23D',
  goldDark: '#C6822A',
  goldLight: '#FCE7C4',
  sage: '#4F8F5B',
  sageDark: '#3A6E44',
  sageLight: '#D9EEDD',
  teal: '#2F8583',
  tealDark: '#226463',
  tealLight: '#D2ECEB',
  plum: '#8A5A96',
  plumDark: '#6C4576',
  plumLight: '#EBDBEE',
  berry: '#C0416A',
  berryDark: '#9A3153',
  berryLight: '#F6DAE3',
};

// Consolidated semantic status colors — the SAME good/moderate/high
// tiering used all over the app (nutrient %DV, NOVA processing level,
// personalization signals) was previously hand-coded as repeated magic
// hex values across ResultScreen.js and OnboardingScreen.js. One
// canonical source here means a future palette tweak happens in one
// place, not a dozen.
export const STATUS = {
  good: VIBRANT.sage,
  goodBg: VIBRANT.sageLight,
  moderate: VIBRANT.gold,
  moderateBg: VIBRANT.goldLight,
  high: '#BA1A1A',
  highBg: '#FFDAD6',
  info: VIBRANT.teal,
  infoBg: VIBRANT.tealLight,
  neutral: '#81756F',
  neutralBg: '#EBE8E1',
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 16,
  lg: 24,
  xl: 40,
  xxl: 64,
  gutter: 20,
  marginMobile: 20,
  marginDesktop: 80,
  base: 8,
};

export const RADIUS = {
  sm: 4,
  md: 8,
  lg: 16,
  xl: 24,
  full: 999,
};

export const FONT_SIZES = {
  xs: 12,
  sm: 14,
  md: 16,
  lg: 18,
  xl: 24,
  xxl: 32,
  display: 48,
};

// Keys map to the exact font names registered via expo-font in App.js.
export const FONT_FAMILIES = {
  headline: 'PlayfairDisplay_700Bold',
  body: 'PlusJakartaSans_400Regular',
  label: 'PlusJakartaSans_600SemiBold',
};

export const SHADOWS = {
  editorial: {
    shadowColor: '#3C2A21',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.08,
    shadowRadius: 40,
    elevation: 4,
  },
  subtle: {
    shadowColor: '#3C2A21',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.05,
    shadowRadius: 12,
    elevation: 2,
  },
  nav: {
    shadowColor: '#3C2A21',
    shadowOffset: { width: 0, height: -10 },
    shadowOpacity: 0.08,
    shadowRadius: 40,
    elevation: 8,
  },
};
