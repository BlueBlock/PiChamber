import type { IconName } from '@/components/icon/icons';
import { iconSpriteData } from '@/components/icon/sprite';

/**
 * Icons a plugin manifest may name. Manifests are data, so the sprite
 * generator cannot see their icon names; this typed record puts them in the
 * sprite, and an unknown name falls back instead of drawing nothing.
 */
const PLUGIN_ICONS: Record<string, IconName> = {
  artboard: 'artboard',
  'robot-2': 'robot-2',
  puzzle: 'puzzle',
  lightbulb: 'lightbulb',
  'shield-check': 'shield-check',
  eye: 'eye',
  brain: 'brain',
  search: 'search',
};

/** Filled forms, drawn when a plugin's composer toggle is on. */
const PLUGIN_ICONS_FILLED: Record<string, IconName> = {
  artboard: 'artboard-fill',
  'robot-2': 'robot-2-fill',
  puzzle: 'puzzle-fill',
  lightbulb: 'lightbulb-fill',
  'shield-check': 'shield-check-fill',
  eye: 'eye-fill',
  brain: 'brain-fill',
  search: 'search-fill',
};

const FALLBACK_PLUGIN_ICON = 'puzzle';

const known = (name: string | undefined): string => (
  name && Object.hasOwn(PLUGIN_ICONS, name) ? name : FALLBACK_PLUGIN_ICON
);

export const resolvePluginIcon = (name: string | undefined, filled = false): IconName => (
  (filled ? PLUGIN_ICONS_FILLED : PLUGIN_ICONS)[known(name)]
);

/**
 * An icon for a control a Pi extension declares: resolves any icon present in
 * the UI sprite (preferring its `-fill` glyph when filled and available), and
 * returns `null` for unknown names so the pill keeps its label instead of
 * drawing a fallback puzzle glyph.
 */
export const resolveExtensionControlIcon = (name: string | undefined, filled = false): IconName | null => {
  if (!name) return null;
  if (filled) {
    if (Object.hasOwn(PLUGIN_ICONS_FILLED, name)) return PLUGIN_ICONS_FILLED[name];
    const filledName = `${name}-fill`;
    if (Object.hasOwn(iconSpriteData, filledName)) return filledName as IconName;
  }
  if (Object.hasOwn(PLUGIN_ICONS, name)) return PLUGIN_ICONS[name];
  return Object.hasOwn(iconSpriteData, name) ? (name as IconName) : null;
};
