import type { Season } from './seasons';
import type { Venue } from './venue';

/**
 * The airship's banner: operator configuration, not code. The banner is a slot the mall can sell or
 * use for its own campaigns, so it rotates between a few messages, one every ROTATE_MS:
 *
 * - the active season's name (out of season, the welcome line),
 * - a sponsor: whoever bought the slot this month,
 * - an opening: a store from the directory. If the store is not in the map data the message is
 *   skipped, so a typo never flies over the mall.
 *
 * `?banner=Hola%20Real%20Plaza` previews a custom message on its own, for demos (shown as plain text).
 */
export const BANNER = {
  welcome: 'Welcome to Greenfield',
  /** A fictional sponsor for the demo. */
  sponsor: 'Presented by Northwind Coffee Co.',
  /** Must match a store's name in the directory. */
  opening: 'Uniqlo',
  rotateMs: 9_000,
};

/** The banner's messages, in order. */
export function bannerMessages(season: Season | undefined, venue: Venue): string[] {
  const custom = new URLSearchParams(location.search).get('banner')?.trim();
  if (custom) return [custom.slice(0, 60)];
  const opening = venue.stores.find((s) => s.name === BANNER.opening);
  return [season?.name ?? BANNER.welcome, BANNER.sponsor, ...(opening ? [`Now open: ${opening.name}`] : [])].filter(Boolean);
}
