import { describe, expect, test } from 'bun:test';

import { resolveExtensionControlIcon, resolvePluginIcon } from './icons';

describe('resolvePluginIcon', () => {
  test('resolves manifest icons and falls back to puzzle for unknown names', () => {
    expect(resolvePluginIcon('shield-check')).toBe('shield-check');
    expect(resolvePluginIcon('shield-check', true)).toBe('shield-check-fill');
    expect(resolvePluginIcon('not-a-manifest-icon')).toBe('puzzle');
    expect(resolvePluginIcon('__proto__', true)).toBe('puzzle-fill');
  });
});

describe('resolveExtensionControlIcon', () => {
  test('resolves plugin icons and filled toggle variants', () => {
    expect(resolveExtensionControlIcon('eye')).toBe('eye');
    expect(resolveExtensionControlIcon('eye', true)).toBe('eye-fill');
    expect(resolveExtensionControlIcon('brain', true)).toBe('brain-fill');
  });

  test('resolves any known sprite icon and falls back to outline when no -fill exists', () => {
    expect(resolveExtensionControlIcon('shield-keyhole')).toBe('shield-keyhole');
    expect(resolveExtensionControlIcon('shield-keyhole', true)).toBe('shield-keyhole');
    expect(resolveExtensionControlIcon('lock')).toBe('lock');
    expect(resolveExtensionControlIcon('equalizer')).toBe('equalizer');
  });

  test('returns null for unknown or prototype keys instead of a fallback glyph', () => {
    expect(resolveExtensionControlIcon(undefined)).toBeNull();
    expect(resolveExtensionControlIcon('')).toBeNull();
    expect(resolveExtensionControlIcon('not-in-sprite')).toBeNull();
    expect(resolveExtensionControlIcon('toString')).toBeNull();
    expect(resolveExtensionControlIcon('__proto__', true)).toBeNull();
  });
});
