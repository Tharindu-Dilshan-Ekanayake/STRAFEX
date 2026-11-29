import { assetUrls, baseBodyUrl, isRealId, PART_SLOTS, skinCompositeUrl, skinIdOrDefault, WORN_SLOTS } from './avatarAssets'

/**
 * Starts downloading your avatar while the page is still starting up.
 *
 * The avatar code (and three's loaders) only arrive after the 3D scene's first frame, and
 * the loading screen waits for your avatar - so on a phone network its files used to start
 * ~2 s late, one after another. A `<link rel="preload">` per file starts them all at once,
 * straight away, without pulling the loaders into the first download; when the avatar code
 * asks for the same URL the browser hands it the preloaded copy.
 *
 * Request modes match the loaders exactly, or the browser downloads twice: three's
 * FileLoader (GLB, OBJ) fetches without credentials -> as="fetch" crossorigin="anonymous";
 * its ImageLoader sets img.crossOrigin = 'anonymous' -> as="image" crossorigin="anonymous".
 */

const hinted = new Set()

function hint(url, as) {
  if (!url || hinted.has(url) || typeof document === 'undefined') return
  hinted.add(url)
  const link = document.createElement('link')
  link.rel = 'preload'
  link.as = as
  link.crossOrigin = 'anonymous'
  link.href = url
  document.head.appendChild(link)
}

/** The base body every avatar is built on (player.glb). */
export function preloadAvatarBody() {
  try {
    hint(baseBodyUrl(), 'fetch')
  } catch {
    // No Boxity environment yet: the avatar code loads it as before.
  }
}

/** Everything the given outfit draws: skin texture, body parts, worn items. */
export function preloadOutfit(equipped) {
  try {
    // An uploaded custom character comes from its own info lookup: nothing to guess here.
    if (isRealId(equipped?.characterId)) return
    hint(skinCompositeUrl(equipped) || assetUrls.skinTexture(skinIdOrDefault(equipped?.skinId)), 'image')
    for (const [slot, cfg] of Object.entries(PART_SLOTS)) {
      const id = equipped?.[cfg.idKey]
      if (isRealId(id)) hint(assetUrls.part(slot, id), 'fetch')
    }
    for (const cfg of Object.values(WORN_SLOTS)) {
      const id = equipped?.[cfg.idKey]
      if (!isRealId(id)) continue
      hint(cfg.mesh(id), 'fetch')
      hint(cfg.texture(id), 'image')
    }
  } catch {
    // Only a head start: the avatar code loads whatever this missed.
  }
}
