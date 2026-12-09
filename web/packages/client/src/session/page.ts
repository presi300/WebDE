// Page helpers the session layers share: the hidden textarea that takes
// keyboard input (the keysink), and what the shell is doing (typing into
// its own fields, animations on).

export const keysink = () => document.getElementById('keysink') as HTMLTextAreaElement;

export const viewHeight = () => window.visualViewport?.height ?? window.innerHeight;

/** Empty the hidden textarea but for one space before the caret: phone
 * keyboards only report Backspace when there's something to delete. */
export function resetKeysink() {
  const k = keysink();
  if (k.value === ' ' && k.selectionStart === 1) return;
  k.value = ' ';
  k.setSelectionRange(1, 1);
}

/** Animations wanted (the Appearance setting, and the system's). */
export const animationsOn = () => !document.documentElement.classList.contains('no-anim') && !matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Typing into the shell's own inputs, or using its dialogs and menus:
 * keys aren't for apps then. */
export function isTyping() {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el.id === 'keysink') return false;
  if (el.closest?.('.dialog, .popover, .context-menu')) return true;
  return el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable;
}
