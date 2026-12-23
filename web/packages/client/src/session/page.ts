// Page helpers the session layers share: the hidden textarea that takes
// keyboard input (the keysink), and what the shell is doing (typing into
// its own fields, animations on).

/** The hidden textarea that has the keyboard while an app window is
 * focused. Made here if the page doesn't have one (base.css hides it). */
export function keysink(): HTMLTextAreaElement {
  let k = document.getElementById('keysink') as HTMLTextAreaElement | null;
  if (!k) {
    k = document.createElement('textarea');
    k.id = 'keysink';
    k.tabIndex = -1;
    k.setAttribute('aria-hidden', 'true');
    // Phone keyboards stay away until asked for (Session.showKeyboard).
    k.inputMode = 'none';
    for (const [a, v] of [['autocomplete', 'off'], ['autocorrect', 'off'], ['autocapitalize', 'off'], ['spellcheck', 'false']]) k.setAttribute(a, v);
    document.body.append(k);
  }
  return k;
}

export const viewHeight = () => window.visualViewport?.height ?? window.innerHeight;

/** What the hidden textarea holds: the text around the app's caret, or
 * nothing but one space before its own (phone keyboards only report Backspace
 * when there's something to delete). */
export function fillKeysink(text = ' ', start = text.length, end = start) {
  const k = keysink();
  // (Not when it's so already: that would disturb some input methods.)
  if (k.value !== text) k.value = text;
  if (k.selectionStart !== start || k.selectionEnd !== end) k.setSelectionRange(start, end);
}

/** Animations wanted (the Appearance setting, and the system's). */
export const animationsOn = () => !document.documentElement.classList.contains('no-anim') && !matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Typing into the shell's own inputs, or using its dialogs and menus:
 * keys aren't for apps then. */
export function isTyping() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el.id === 'keysink') return false;
  if (el.closest?.('.dialog, .popover, .context-menu, [data-overlay]')) return true;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
