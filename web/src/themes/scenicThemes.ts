import type { ThemeDefinition, ThemePalette } from './themes';

/**
 * The themes with a scene: a drawing behind the library (scenes.ts, loaded only when one is
 * chosen) and a palette to go with it.
 *
 * Colours, in this order: background, surface, raised surface, text, muted text, accent, text on
 * the accent, then the marks for favourite, recent and last opened scores. They were worked out
 * together, and themes.test.ts holds them to it: text at least 4.5:1, marks at least 3:1, and the
 * marks and the accent easy to tell apart, also for people who don't see red and green apart.
 */
const palette = (colours: string, group: 'light' | 'dark'): ThemePalette => {
  const c = colours.split(' ');
  const rgb = [1, 3, 5].map((i) => parseInt(c[3].slice(i, i + 2), 16)).join(', ');
  return {
    bgCanvas: c[0],
    bgSurface: c[1],
    bgElevated: c[2],
    borderSubtle: `rgba(${rgb}, ${group === 'light' ? 0.13 : 0.15})`,
    textPrimary: c[3],
    textMuted: c[4],
    accent: c[5],
    accentFg: c[6],
    favorite: c[7],
    recent: c[8],
    lastOpened: c[9],
  };
};

export const SCENE_CATEGORIES = [
  { id: 'sky', label: 'Sky & Space' },
  { id: 'nature', label: 'Nature & Seasons' },
  { id: 'water', label: 'Oceans, Lakes & Rivers' },
  { id: 'places', label: 'Cities & Neon' },
  { id: 'animals', label: 'Animals & Pets' },
  { id: 'music', label: 'Music' },
  { id: 'stories', label: 'Old Times & Adventures' },
  { id: 'gradients', label: 'Gradients' },
] as const;
export type SceneCategory = (typeof SCENE_CATEGORIES)[number]['id'];

// prettier-ignore
const ROWS = [
  // Sky & Space
  ['aurora', 'sky', 'Northern Lights', 'Green ribbons over a frozen ridge', 'dark',
    '#00111f #021d2e #0b2b3e #ebf3f9 #9eb5c5 #4ade9b #03130b #db8908 #ae84f2 #c3cefe'],
  ['galaxy', 'sky', 'Spiral Galaxy', 'A swirl of violet stars', 'dark',
    '#0e0723 #191231 #251f41 #f1f1fa #b0aec6 #c084fc #130c1a #f2cf3b #0fd4bb #ed7940'],
  ['stargazer', 'sky', 'Starry Night', 'A telescope under a clear sky', 'dark',
    '#06102a #0f1b38 #1a2949 #eef2fa #a6b1c8 #fcd34d #140f02 #db8908 #0fd4bb #ae84f2'],
  ['nebula', 'sky', 'Nebula', 'Glowing clouds of rose and teal', 'dark',
    '#1b061a #281026 #371c35 #f7eff6 #bea9bc #f472b6 #190a11 #ffc66e #7db138 #42a3fd'],
  ['full-moon', 'sky', 'Full Moon', 'Silver light on quiet hills', 'dark',
    '#0c1723 #172231 #233040 #edf2fa #a3b3c8 #b8c7e6 #090f1c #f2cf3b #ed7940 #d476cd'],
  ['sunrise', 'sky', 'Sunrise', 'First light in peach and rose', 'light',
    '#feeadf #fffaf7 #f9daca #2d1a10 #735647 #bf3e05 #ffffff #8c0452 #0a87aa #383da2'],
  ['sunset', 'sky', 'Sunset', 'A burning sky over the sea', 'dark',
    '#2e0912 #3d151d #4e2129 #faeff0 #c6a8ac #fb923c #190c03 #f2cf3b #0fd4bb #a2b2ff'],
  ['daydream', 'sky', 'Daydream', 'Soft clouds on a blue afternoon', 'light',
    '#ddf2ff #f8fcfe #cee5f4 #0d222d #446274 #196cb5 #ffffff #90790c #385802 #791f75'],
  // Nature & Seasons
  ['alpine', 'nature', 'Alpine Peaks', 'Snowcaps above the pines', 'light',
    '#deeef5 #f7fcfe #cfe2ea #0a232c #416371 #0f6e84 #ffffff #aa6a0c #90101a #5c2f95'],
  ['meadow', 'nature', 'Spring Meadow', 'Poppies, daisies and green hills', 'light',
    '#e9f3da #f9fcf5 #dbe6ca #1b220f #586246 #397718 #ffffff #8c0452 #0a87aa #383da2'],
  ['autumn', 'nature', 'Autumn Woods', 'Copper leaves in low sun', 'dark',
    '#250f06 #321b10 #42271b #f9efeb #c5ab9f #f08c3a #190c03 #f2cf3b #0fd4bb #ae84f2'],
  ['rainforest', 'nature', 'Rainforest', 'Deep green under a tall canopy', 'dark',
    '#01190d #0a2518 #153425 #ebf4ef #9fb8a9 #5ee08f #051309 #db8908 #c3cefe #d476cd'],
  ['blossom', 'nature', 'Cherry Blossom', 'Petals drifting on the breeze', 'light',
    '#fde8ef #fdfafb #f2dae2 #2c1820 #73535f #b82e63 #ffffff #aa6a0c #385802 #0a87aa'],
  ['snowfall', 'nature', 'Winter Snow', 'Fresh powder and frosted pines', 'light',
    '#e8f2f9 #f9fbfe #dae5ed #0e212e #466175 #31659c #ffffff #aa6a0c #385802 #078e7d'],
  ['polar-night', 'nature', 'Snowy Night', 'A lit cabin in the drifts', 'dark',
    '#07162a #112238 #1c3049 #edf2fa #a3b3c8 #fbbf5a #160e02 #fa618e #18edf6 #8394fe'],
  ['dunes', 'nature', 'Desert Dunes', 'Sand ridges in the midday sun', 'light',
    '#fbe8ce #fefaf5 #f0dabd #291d0b #6d5a41 #a8480f #ffffff #8c0452 #0a87aa #383da2'],
  ['cactus-night', 'nature', 'Cactus Moon', 'The desert after dark', 'dark',
    '#1b0f28 #271a36 #362746 #f3f0f8 #b6acc3 #f4a261 #190c03 #f2cf3b #0fd4bb #c4a4fd'],
  ['campfire', 'nature', 'Campfire', 'A tent and a fire under the stars', 'dark',
    '#210e09 #2e1913 #3e251f #faefec #c6aaa2 #ff9d47 #190c03 #f462a4 #18edf6 #8394fe'],
  ['fireflies', 'nature', 'Firefly Forest', 'Tiny lights between the trees', 'dark',
    '#091506 #132110 #1f2f1c #eef4ec #a6b7a2 #e3e85a #101102 #db8908 #0fd4bb #ae84f2'],
  // Oceans, Lakes & Rivers
  ['deep-ocean', 'water', 'Deep Ocean', 'Sunbeams fading into the blue', 'dark',
    '#001623 #002334 #023146 #eaf3f9 #9cb5c4 #38c6f4 #011219 #f2cf3b #7db138 #ff958e'],
  ['seaside', 'water', 'Seaside', 'Sails, gulls and warm sand', 'light',
    '#d9f4fb #f5fdff #c9e8f0 #07232a #3f646e #0b7285 #ffffff #aa6a0c #90101a #5c2f95'],
  ['coral-reef', 'water', 'Coral Reef', 'Bright fish in a turquoise lagoon', 'dark',
    '#011d1e #002a2c #003a3c #e9f4f5 #98b8ba #ff8a70 #1b0a07 #f2cf3b #8394fe #07d0d8'],
  ['river-valley', 'water', 'River Valley', 'A bright river through soft hills', 'light',
    '#dff4ea #f7fdfa #d0e8dc #0d251b #456657 #0f766e #ffffff #99740a #90101a #4c55bc'],
  ['mirror-lake', 'water', 'Mirror Lake', 'Dusk doubled in still water', 'dark',
    '#15182f #20243d #2c324f #eff1fa #aab0c8 #e9a5d0 #180a13 #f2cf3b #7db138 #8394fe'],
  ['lighthouse', 'water', 'Lighthouse', 'A beam across a stormy sea', 'dark',
    '#011a21 #09262e #15343d #e9f4f7 #99b7c1 #fde047 #130f02 #db8908 #0fd4bb #ae84f2'],
  // Cities & Neon
  ['city-lights', 'places', 'City Lights', 'Ten thousand windows at midnight', 'dark',
    '#0a1121 #141c2e #202a3e #eef2fa #a6b1c8 #fbbf24 #150e02 #fa618e #18edf6 #8394fe'],
  ['little-town', 'places', 'Little Town', 'Crooked roofs and warm lamps', 'dark',
    '#1d162a #2a2238 #382f48 #f3f0f9 #b4acc5 #ffb454 #180d02 #fd6178 #8394fe #07d0d8'],
  ['rainy-street', 'places', 'Rainy Street', 'Reflections and umbrellas', 'dark',
    '#0b1a22 #16262e #22343d #eaf3f8 #9bb6c3 #7dd3fc #02121a #ffc66e #f2716a #ae84f2'],
  ['cyberpunk', 'places', 'Cyberpunk', 'Acid yellow on a chrome skyline', 'dark',
    '#0a071f #14112c #201e3d #f1f1fa #aeaec7 #f5ee30 #111002 #db8908 #0fd4bb #ae84f2'],
  ['synthwave', 'places', 'Synthwave', 'A neon grid into the sunset', 'dark',
    '#17062d #23113c #311d4e #f3f0f9 #b4acc5 #ff5fd2 #180a13 #f2cf3b #00f2d5 #ed7940'],
  // Animals & Pets
  ['cats', 'animals', 'Cat Café', 'Curious cats on the windowsill', 'light',
    '#fbecde #fffaf6 #efdece #2b1c0c #705943 #a6511c #ffffff #8c0452 #0a87aa #383da2'],
  ['dogs', 'animals', 'Good Dog', 'Wagging tails in the park', 'light',
    '#ddf4f6 #f6fdfd #cde7ea #062427 #3e656a #1f6f8b #ffffff #aa6a0c #90101a #5c2f95'],
  ['fox', 'animals', 'Midnight Fox', 'A fox among the ferns', 'dark',
    '#1f0f06 #2c1a10 #3c271c #f9f0eb #c4ab9e #ff8b4a #1a0b04 #f2cf3b #0fd4bb #ae84f2'],
  ['owl', 'animals', 'Night Owl', 'Wide eyes on a mossy branch', 'dark',
    '#1a1207 #271e11 #352b1c #f7f1e9 #bfae99 #f2c14e #150e02 #fa618e #18edf6 #8394fe'],
  ['penguins', 'animals', 'Penguin Parade', 'Waddling across the ice', 'light',
    '#def1f7 #f7fcfe #cee4eb #08232b #40646f #0c5f9e #ffffff #aa6a0c #90101a #078e7d'],
  ['koi', 'animals', 'Koi Pond', 'Slow circles under lily pads', 'dark',
    '#01201e #002e2b #083c3a #e9f5f3 #99b9b6 #ff7f50 #1a0b06 #f2cf3b #0fd4bb #ae84f2'],
  ['bunnies', 'animals', 'Bunny Hill', 'Long ears in the clover', 'light',
    '#e5f3e5 #f8fcf8 #d7e6d6 #142415 #4e654e #a33d72 #ffffff #99740a #385802 #4c55bc'],
  ['whale', 'animals', 'Whale Song', 'A giant gliding through the deep', 'dark',
    '#001730 #05233e #0f3150 #ecf3fa #a1b3c7 #8bb8ff #070f1c #ffc66e #ed7940 #15b7a1'],
  // Instruments
  ['midnight-keys', 'music', 'Midnight Keys', 'Black lacquer and ivory after hours', 'dark',
    '#0f0d0b #1b1815 #282422 #f8f0ea #c2ac9b #e8d5a8 #150e02 #db8908 #8394fe #15b7a1'],
  ['ivory-keys', 'music', 'Ivory Keys', 'Bright keys on warm maple', 'light',
    '#f7efe0 #fdfbf6 #ebe2d0 #271e0a #695c40 #8a4b1d #ffffff #ca3a80 #5c2f95 #0d7dd4'],
  ['concert-hall', 'music', 'Opening Night', 'Red velvet and a golden stage', 'dark',
    '#260406 #350e10 #461a1b #faefee #c7a9a8 #f3c04b #150e02 #fa618e #18edf6 #8394fe'],
  ['jazz-club', 'music', 'Jazz Club', 'Neon, blue smoke and one microphone', 'dark',
    '#0c0c24 #161732 #222443 #f0f1fa #acafc8 #f5b942 #160e02 #fa618e #18edf6 #8394fe'],
  // Old Times & Adventures
  ['gramophone', 'stories', 'Gramophone', 'A crackling record, long ago', 'light',
    '#f4e6ce #fffaf3 #e9d8be #281d0b #6b5b40 #80451a #ffffff #90790c #057176 #4c55bc'],
  ['silent-film', 'stories', 'Silent Film', 'Flickering silver and black', 'dark',
    '#141412 #201f1d #2d2c2a #f5f2e9 #bab198 #d9d5c8 #140f02 #db8908 #ae84f2 #15b7a1'],
  ['castle', 'stories', 'Medieval Castle', 'Banners over the battlements', 'dark',
    '#111826 #1c2433 #293143 #eef2fa #a6b1c8 #e5b84b #150e02 #f462a4 #00f2d5 #42a3fd'],
  ['manuscript', 'stories', 'Illuminated Manuscript', 'Gold leaf, vines and vellum', 'light',
    '#f6eacf #fefbf3 #eaddbe #261e0a #685c40 #9b1c31 #ffffff #99740a #0a87aa #5c2f95'],
  ['pirate', 'stories', 'Pirate Ship', 'Black sails under a pale moon', 'dark',
    '#00121a #001e29 #072c39 #eaf4f8 #9ab6c2 #e9b44c #160e02 #f462a4 #00f2d5 #42a3fd'],
  ['treasure-map', 'stories', 'Treasure Map', 'X marks the spot', 'light',
    '#f4e2c3 #fefbf4 #e9d5b1 #281e0a #68593e #a5281b #ffffff #a26f05 #057176 #4c55bc'],
  // Gradients
  ['peach-fizz', 'gradients', 'Peach Fizz', 'Peach melting into pink', 'light',
    '#feece5 #fefaf9 #f8dcd2 #2d1912 #74554a #bf3b3b #ffffff #8c0452 #ad51a7 #383da2'],
  ['cotton-candy', 'gradients', 'Cotton Candy', 'Pink, lilac and baby blue', 'light',
    '#f8ebfb #fdfafe #ecddef #271a2a #69566e #8b3fb0 #ffffff #aa6a0c #90101a #078e7d'],
  ['mint-breeze', 'gradients', 'Mint Breeze', 'Cool mint to clear sky', 'light',
    '#def7ef #f6fdfb #ceeae2 #0a251e #42665c #0d7a5f #ffffff #90790c #ad51a7 #791f75'],
  ['ember', 'gradients', 'Ember', 'Dark coals, glowing red', 'dark',
    '#210504 #2f0f0c #401b17 #faefed #c7a9a5 #ff7043 #1a0a06 #f2cf3b #0fd4bb #ae84f2'],
  ['tropical', 'gradients', 'Tropical Punch', 'Magenta, orange and teal', 'dark',
    '#250b1b #331627 #432236 #f8eff4 #c2a9b6 #ffb03b #170d02 #fa618e #18edf6 #8394fe'],
  ['twilight', 'gradients', 'Twilight', 'Indigo fading into violet', 'dark',
    '#161332 #211e41 #2e2c53 #f1f1fa #aeaec7 #a5a8ff #0d0e1c #fec941 #f2716a #00f2d5'],
] as const;

export type SceneId = (typeof ROWS)[number][0];

export const SCENIC_THEMES: ThemeDefinition[] = ROWS.map(([id, category, name, subtitle, group, colours]) => ({
  id,
  name,
  subtitle,
  group,
  category,
  palette: palette(colours, group),
}));
