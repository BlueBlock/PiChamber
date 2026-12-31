import { hasOpenDropdown } from '@/hooks/keyboard-shortcut-dom';

const OVERLAY_ESCAPE_SELECTOR = [
  '[data-slot="dropdown-menu-content"]',
  '[data-slot="select-content"]',
  '[data-slot="dialog-content"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="listbox"]',
  '[role="option"]',
].join(',');

export const getTerminalFocusOwner = (target: EventTarget | null): string | null => {
  if (typeof Element === 'undefined' || !(target instanceof Element)) return null;
  const owner = target.closest<HTMLElement>('[data-terminal-owner]');
  if (!owner?.isConnected) return null;
  return owner.dataset.terminalOwner || null;
};

export const isTerminalEventTarget = (target: EventTarget | null): boolean => getTerminalFocusOwner(target) !== null;

/**
 * Whether the focused element (or an open portaled menu/dialog) keeps Escape
 * for itself instead of letting its panel or sheet close: the terminal sends it
 * to the PTY, the file editor's Vim keymap leaves Insert mode with it, and open
 * menus/popovers/dialogs dismiss themselves first.
 */
export const keepsEscape = (target: EventTarget | null, fileEditorKeymap: string): boolean => {
  if (isTerminalEventTarget(target)) return true;
  if (typeof Element !== 'undefined' && target instanceof Element) {
    if (target.closest(OVERLAY_ESCAPE_SELECTOR) !== null) return true;
    const ownerDoc = target.ownerDocument;
    if (ownerDoc && hasOpenDropdown(ownerDoc)) return true;
    if (fileEditorKeymap === 'vim' && target.closest('.cm-editor') !== null) return true;
  } else if (typeof document !== 'undefined' && hasOpenDropdown(document)) {
    return true;
  }
  return false;
};
