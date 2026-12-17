import { Platform, View } from 'react-native';

// Browser password managers (Chrome, Edge, Safari, Firefox) work with
// real HTML forms: they watch the form for a submit event and they read
// the username / password fields inside it. React Native has no form
// element, so on the web this wrapper renders a plain <form> and puts
// the existing React Native views inside it. Saving a password and
// filling it later are then normal browser behaviour, not something the
// app imitates.
//
// On Android, iOS and Expo Go it renders a plain View, so the native
// layouts are unchanged.
const FORM_STYLE = { display: 'flex', flexDirection: 'column', gap: 16, width: '100%' };
const VIEW_STYLE = { gap: 16, width: '100%' };

export default function AuthForm({ onSubmit, formRef, children }) {
  if (Platform.OS === 'web') {
    return (
      <form ref={formRef} onSubmit={onSubmit} noValidate style={FORM_STYLE}>
        {children}
      </form>
    );
  }

  return <View style={VIEW_STYLE}>{children}</View>;
}
