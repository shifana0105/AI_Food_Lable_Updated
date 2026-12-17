import { Platform } from 'react-native';

// Small helpers for the two things React Native's TextInput cannot do on
// the web: give an input a stable HTML `name`, and read the value the
// browser put there. Neither touches the native builds.
//
// React Native Web does not forward a `name` prop, but it does forward
// `nativeID` as the element's `id`. So each field gets a fixed id, and the
// name is set on the element with that id.
//
// React also re-applies the input's own props after every keystroke
// (restoreControlledState), which clears a name that was set from
// outside. A small observer puts the name back, so the field keeps it
// while the user types.

const watched = new WeakSet();

/**
 * Sets the HTML `name` of the input that has the given id, and keeps it
 * there. Browsers use the name to group the username and password fields
 * of one form.
 */
export function setInputName(id, name) {
  if (Platform.OS !== 'web') return;
  const node = typeof document !== 'undefined' ? document.getElementById(id) : null;
  if (!node || typeof node.setAttribute !== 'function') return;

  if (node.getAttribute('name') !== name) node.setAttribute('name', name);

  if (watched.has(node)) return;
  watched.add(node);
  const observer = new MutationObserver(() => {
    if (node.getAttribute('name') !== name) node.setAttribute('name', name);
  });
  observer.observe(node, { attributes: true, attributeFilter: ['name'] });
}

/**
 * Returns the value currently in the input element. Chrome can autofill a
 * field without firing React's change handler, so React state may still
 * be empty while the field looks filled. Reading the element keeps
 * validation correct in that case.
 */
export function readInputValue(ref, fallback) {
  if (Platform.OS !== 'web') return fallback;
  const node = ref?.current;
  if (!node || typeof node.value !== 'string') return fallback;
  return node.value;
}
