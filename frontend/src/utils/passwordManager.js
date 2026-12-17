import { Platform } from 'react-native';

// Asks the browser's own password manager to offer saving the account
// that was just created. This is the Credential Management API that
// Chrome, Edge and Safari implement: the browser draws its own "Save
// password?" prompt, the app never shows a fake one and never stores the
// password itself.
//
// It is only an extra signal. Chrome normally detects the submit of a
// normal sign-up form on its own (see components/AuthForm.js). If the API
// is missing, the browser does nothing, and the app carries on normally.
export async function offerToSavePassword({ email, password, name }) {
  if (Platform.OS !== 'web') return false;
  try {
    const BrowserPasswordCredential = window.PasswordCredential;
    const store = navigator.credentials && navigator.credentials.store;
    if (!BrowserPasswordCredential || typeof store !== 'function') return false;
    if (!email || !password) return false;

    await store.call(
      navigator.credentials,
      new BrowserPasswordCredential({ id: email, password, name: name || email })
    );
    return true;
  } catch (e) {
    // The browser refused (unsupported, insecure context, user policy).
    // That is not an app error — the native form submission has already
    // given the password manager its usual chance to react.
    return false;
  }
}
