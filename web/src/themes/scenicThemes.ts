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
    '#00111f #021d2e #0b2b3e #ebf3f9 #9eb5c5 #4ade9b #03130b #a1b656 #499971 #bba3fb'],
  ['galaxy', 'sky', 'Spiral Galaxy', 'A swirl of violet stars', 'dark',
    '#0e0723 #191231 #251f41 #f1f1fa #b0aec6 #c084fc #130c1a #d4a143 #9c80c1 #13c0d4'],
  ['stargazer', 'sky', 'Starry Night', 'A telescope under a clear sky', 'dark',
    '#06102a #0f1b38 #1a2949 #eef2fa #a6b1c8 #fcd34d #140f02 #cca641 #7d9b57 #82a9fa'],
  ['nebula', 'sky', 'Nebula', 'Glowing clouds of rose and teal', 'dark',
    '#1b061a #281026 #371c35 #f7eff6 #bea9bc #f472b6 #190a11 #e69558 #be7596 #13c0d4'],
  ['full-moon', 'sky', 'Full Moon', 'Silver light on quiet hills', 'dark',
    '#0c1723 #172231 #233040 #edf2fa #a3b3c8 #b8c7e6 #090f1c #d3a2c7 #7786a5 #79b4d2'],
  ['sunrise', 'sky', 'Sunrise', 'First light in peach and rose', 'light',
    '#feeadf #fffaf7 #f9daca #2d1a10 #735647 #bf3e05 #ffffff #a74b6c #897727 #8c3715'],
  ['sunset', 'sky', 'Sunset', 'A burning sky over the sea', 'dark',
    '#2e0912 #3d151d #4e2129 #faeff0 #c6a8ac #fb923c #190c03 #f99299 #c88859 #d9a6f8'],
  ['daydream', 'sky', 'Daydream', 'Soft clouds on a blue afternoon', 'light',
    '#ddf2ff #f8fcfe #cee5f4 #0d222d #446274 #196cb5 #ffffff #a94b61 #897727 #276f2a'],
  // Nature & Seasons
  ['alpine', 'nature', 'Alpine Peaks', 'Snowcaps above the pines', 'light',
    '#deeef5 #f7fcfe #cfe2ea #0a232c #416371 #0f6e84 #ffffff #237752 #5d8893 #314e75'],
  ['meadow', 'nature', 'Spring Meadow', 'Poppies, daisies and green hills', 'light',
    '#e9f3da #f9fcf5 #dbe6ca #1b220f #586246 #397718 #ffffff #a9650d #648e50 #9a436d'],
  ['autumn', 'nature', 'Autumn Woods', 'Copper leaves in low sun', 'dark',
    '#250f06 #321b10 #42271b #f9efeb #c5ab9f #f08c3a #190c03 #f99299 #be7e50 #e8b458'],
  ['rainforest', 'nature', 'Rainforest', 'Deep green under a tall canopy', 'dark',
    '#01190d #0a2518 #153425 #ebf4ef #9fb8a9 #5ee08f #051309 #fa938d #5da171 #d5af4c'],
  ['blossom', 'nature', 'Cherry Blossom', 'Petals drifting on the breeze', 'light',
    '#fde8ef #fdfafb #f2dae2 #2c1820 #73535f #b82e63 #ffffff #a04828 #b1667e #824081'],
  ['snowfall', 'nature', 'Winter Snow', 'Fresh powder and frosted pines', 'light',
    '#e8f2f9 #f9fbfe #dae5ed #0e212e #466175 #31659c #ffffff #885b93 #4f88a5 #1c4579'],
  ['polar-night', 'nature', 'Snowy Night', 'A lit cabin in the drifts', 'dark',
    '#07162a #112238 #1c3049 #edf2fa #a3b3c8 #fbbf5a #160e02 #db9d48 #919549 #75adf8'],
  ['dunes', 'nature', 'Desert Dunes', 'Sand ridges in the midday sun', 'light',
    '#fbe8ce #fefaf5 #f0dabd #291d0b #6d5a41 #a8480f #ffffff #7e620d #b36b51 #963950'],
  ['cactus-night', 'nature', 'Cactus Moon', 'The desert after dark', 'dark',
    '#1b0f28 #271a36 #362746 #f3f0f8 #b6acc3 #f4a261 #190c03 #f591b1 #b38362 #bba3fb'],
  ['campfire', 'nature', 'Campfire', 'A tent and a fire under the stars', 'dark',
    '#210e09 #2e1913 #3e251f #faefec #c6aaa2 #ff9d47 #190c03 #ef8a84 #ba814a #ccb44d'],
  ['fireflies', 'nature', 'Firefly Forest', 'Tiny lights between the trees', 'dark',
    '#091506 #132110 #1f2f1c #eef4ec #a6b7a2 #e3e85a #101102 #db9d48 #919549 #58c38f'],
  // Oceans, Lakes & Rivers
  ['deep-ocean', 'water', 'Deep Ocean', 'Sunbeams fading into the blue', 'dark',
    '#001623 #002334 #023146 #eaf3f9 #9cb5c4 #38c6f4 #011219 #ec93c8 #3c9cbc #a79df5'],
  ['seaside', 'water', 'Seaside', 'Sails, gulls and warm sand', 'light',
    '#d9f4fb #f5fdff #c9e8f0 #07232a #3f646e #0b7285 #ffffff #a15652 #5d8893 #6a5d27'],
  ['coral-reef', 'water', 'Coral Reef', 'Bright fish in a turquoise lagoon', 'dark',
    '#011d1e #002a2c #003a3c #e9f4f5 #98b8ba #ff8a70 #1b0a07 #d5af4c #ce8171 #35c8e7'],
  ['river-valley', 'water', 'River Valley', 'A bright river through soft hills', 'light',
    '#dff4ea #f7fdfa #d0e8dc #0d251b #456657 #0f766e #ffffff #8d653e #5e8a83 #2a5938'],
  ['mirror-lake', 'water', 'Mirror Lake', 'Dusk doubled in still water', 'dark',
    '#15182f #20243d #2c324f #eff1fa #aab0c8 #e9a5d0 #180a13 #f6a88d #ba86a4 #b1aaf1'],
  ['lighthouse', 'water', 'Lighthouse', 'A beam across a stormy sea', 'dark',
    '#011a21 #09262e #15343d #e9f4f7 #99b7c1 #fde047 #130f02 #ccb44d #ce8171 #52c2f6'],
  // Cities & Neon
  ['city-lights', 'places', 'City Lights', 'Ten thousand windows at midnight', 'dark',
    '#0a1121 #141c2e #202a3e #eef2fa #a6b1c8 #fbbf24 #150e02 #d4a143 #7a8bcc #cf9cee'],
  ['little-town', 'places', 'Little Town', 'Crooked roofs and warm lamps', 'dark',
    '#1d162a #2a2238 #382f48 #f3f0f9 #b4acc5 #ffb454 #180d02 #f99581 #be8e4f #d9a6f8'],
  ['rainy-street', 'places', 'Rainy Street', 'Reflections and umbrellas', 'dark',
    '#0b1a22 #16262e #22343d #eaf3f8 #9bb6c3 #7dd3fc #02121a #d6ad68 #c38682 #79b4d2'],
  ['cyberpunk', 'places', 'Cyberpunk', 'Acid yellow on a chrome skyline', 'dark',
    '#0a071f #14112c #201e3d #f1f1fa #aeaec7 #f5ee30 #111002 #ef8890 #9582c5 #b8ae47'],
  ['synthwave', 'places', 'Synthwave', 'A neon grid into the sunset', 'dark',
    '#17062d #23113c #311d4e #f3f0f9 #b4acc5 #ff5fd2 #180a13 #c2aa42 #c17c58 #ec93c8'],
  // Animals & Pets
  ['cats', 'animals', 'Cat Café', 'Curious cats on the windowsill', 'light',
    '#fbecde #fffaf6 #efdece #2b1c0c #705943 #a6511c #ffffff #b35469 #467f9c #3a6d1a'],
  ['dogs', 'animals', 'Good Dog', 'Wagging tails in the park', 'light',
    '#ddf4f6 #f6fdfd #cde7ea #062427 #3e656a #1f6f8b #ffffff #8d653e #5f8797 #675380'],
  ['fox', 'animals', 'Midnight Fox', 'A fox among the ferns', 'dark',
    '#1f0f06 #2c1a10 #3c271c #f9f0eb #c4ab9e #ff8b4a #1a0b04 #f891a5 #c17c58 #9dc36a'],
  ['owl', 'animals', 'Night Owl', 'Wide eyes on a mossy branch', 'dark',
    '#1a1207 #271e11 #352b1c #f7f1e9 #bfae99 #f2c14e #150e02 #f99299 #a98b41 #aac060'],
  ['penguins', 'animals', 'Penguin Parade', 'Waddling across the ice', 'light',
    '#def1f7 #f7fcfe #cee4eb #08232b #40646f #0c5f9e #ffffff #a9650d #537ba2 #676004'],
  ['koi', 'animals', 'Koi Pond', 'Slow circles under lily pads', 'dark',
    '#01201e #002e2b #083c3a #e9f5f3 #99b9b6 #ff7f50 #1a0b06 #dfb956 #66aa79 #43d1f1'],
  ['bunnies', 'animals', 'Bunny Hill', 'Long ears in the clover', 'light',
    '#e5f3e5 #f8fcf8 #d7e6d6 #142415 #4e654e #a33d72 #ffffff #a75423 #ae6686 #3a6d1a'],
  ['whale', 'animals', 'Whale Song', 'A giant gliding through the deep', 'dark',
    '#001730 #05233e #0f3150 #ecf3fa #a1b3c7 #8bb8ff #070f1c #d79dd5 #7191bd #74d8f1'],
  // Instruments
  ['midnight-keys', 'music', 'Midnight Keys', 'Black lacquer and ivory after hours', 'dark',
    '#0f0d0b #1b1815 #282422 #f8f0ea #c2ac9b #e8d5a8 #150e02 #eaaba6 #938564 #a4b27c'],
  ['ivory-keys', 'music', 'Ivory Keys', 'Bright keys on warm maple', 'light',
    '#f7efe0 #fdfbf6 #ebe2d0 #271e0a #695c40 #8a4b1d #ffffff #806e1c #a96e6a #6c3300'],
  ['concert-hall', 'music', 'Opening Night', 'Red velvet and a golden stage', 'dark',
    '#260406 #350e10 #461a1b #faefee #c7a9a8 #f3c04b #150e02 #cca641 #c17c58 #f99299'],
  ['jazz-club', 'music', 'Jazz Club', 'Neon, blue smoke and one microphone', 'dark',
    '#0c0c24 #161732 #222443 #f0f1fa #acafc8 #f5b942 #160e02 #ca9838 #9582c5 #66b1f6'],
  // Old Times & Adventures
  ['gramophone', 'stories', 'Gramophone', 'A crackling record, long ago', 'light',
    '#f4e6ce #fffaf3 #e9d8be #281d0b #6b5b40 #80451a #ffffff #8d671d #3c867c #455f1a'],
  ['silent-film', 'stories', 'Silent Film', 'Flickering silver and black', 'dark',
    '#141412 #201f1d #2d2c2a #f5f2e9 #bab198 #d9d5c8 #140f02 #daa886 #98906d #93cdad'],
  ['castle', 'stories', 'Medieval Castle', 'Banners over the battlements', 'dark',
    '#111826 #1c2433 #293143 #eef2fa #a6b1c8 #e5b84b #150e02 #fa938d #b2954a #8fa5fa'],
  ['manuscript', 'stories', 'Illuminated Manuscript', 'Gold leaf, vines and vellum', 'light',
    '#f6eacf #fefbf3 #eaddbe #261e0a #685c40 #9b1c31 #ffffff #ab4c55 #967028 #1d6621'],
  ['pirate', 'stories', 'Pirate Ship', 'Black sails under a pale moon', 'dark',
    '#00121a #001e29 #072c39 #eaf4f8 #9ab6c2 #e9b44c #160e02 #c08f2d #478ebc #25bedd'],
  ['treasure-map', 'stories', 'Treasure Map', 'X marks the spot', 'light',
    '#f4e2c3 #fefbf4 #e9d5b1 #281e0a #68593e #a5281b #ffffff #755900 #aa6051 #903b65'],
  // Gradients
  ['peach-fizz', 'gradients', 'Peach Fizz', 'Peach melting into pink', 'light',
    '#feece5 #fefaf9 #f8dcd2 #2d1912 #74554a #bf3b3b #ffffff #ad720d #b1667e #8e3231'],
  ['cotton-candy', 'gradients', 'Cotton Candy', 'Pink, lilac and baby blue', 'light',
    '#f8ebfb #fdfafe #ecddef #271a2a #69566e #8b3fb0 #ffffff #ab4c55 #946eab #0a61a0'],
  ['mint-breeze', 'gradients', 'Mint Breeze', 'Cool mint to clear sky', 'light',
    '#def7ef #f6fdfb #ceeae2 #0a251e #42665c #0d7a5f #ffffff #797120 #438d98 #176490'],
  ['ember', 'gradients', 'Ember', 'Dark coals, glowing red', 'dark',
    '#210504 #2f0f0c #401b17 #faefed #c7a9a5 #ff7043 #1a0a06 #cca641 #c37960 #f591b1'],
  ['tropical', 'gradients', 'Tropical Punch', 'Magenta, orange and teal', 'dark',
    '#250b1b #331627 #432236 #f8eff4 #c2a9b6 #ffb03b #170d02 #f99299 #b58545 #35cebd'],
  ['twilight', 'gradients', 'Twilight', 'Indigo fading into violet', 'dark',
    '#161332 #211e41 #2e2c53 #f1f1fa #aeaec7 #a5a8ff #0d0e1c #f192bd #8f94c6 #80c7f8'],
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
