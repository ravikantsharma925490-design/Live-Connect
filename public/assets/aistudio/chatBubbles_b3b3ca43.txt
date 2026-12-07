/**
 * chatBubbles.ts  (put this file at src/lib/chatBubbles.ts)
 *
 * 24 original, sticker-style chat bubbles for LiveConnect.
 * Pure data + tiny helpers (no React, no JSX, no imports, no import.meta),
 * so it can be used by the client and by the server (for id validation).
 *
 * HOW A BUBBLE IS DRAWN (important)
 * A bubble stretches to any message size, so it is NOT one picture.
 * It is made of:
 *   1. a BODY  (a normal div: background = body.fill, border, border-radius)
 *   2. optional STRIP (a thin coloured bar inside the body, bottom edge)
 *   3. PARTS   (small SVG pictures: ears, heads, tails, feet...) that are
 *      absolutely positioned and glued to one corner of the body:
 *        anchor 'tl' = top-left of body     anchor 'tr' = top-right of body
 *        anchor 'bl' = bottom-left of body  anchor 'br' = bottom-right of body
 *      layer 'behind' = drawn UNDER the body (ears, legs, tails stick out)
 *      layer 'front'  = drawn ON TOP of the body (faces, eyes)
 *
 * Use partCss(part) for the position and partDataUri(part) as <img src>.
 * overhang = how many px the parts stick out of the body on each side
 *            (add that much margin around the bubble so nothing is cut off).
 * pad      = extra padding for the TEXT so it does not sit under a face.
 */

export type BubbleAnchor = 'tl' | 'tr' | 'bl' | 'br';
export type BubbleLayer = 'behind' | 'front';

export interface BubblePart {
  anchor: BubbleAnchor;
  /** offset of the part's top-left corner from the anchor point (px) */
  x: number;
  y: number;
  w: number;
  h: number;
  layer: BubbleLayer;
  /** self-contained SVG markup (has xmlns, viewBox, width, height) */
  svg: string;
}

export interface BubbleStrip {
  fill: string;
  stroke: string | null;
  left: number;
  right: number;
  bottom: number;
  height: number;
  radius: number;
}

export interface Sides {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

export interface BubbleStyle {
  id: string;
  name: string;
  body: {
    fill: string;
    stroke: string | null;
    strokeWidth: number;
    radius: number;
  };
  textColor: string;
  overhang: Sides;
  pad: Sides;
  strip?: BubbleStrip;
  parts: BubblePart[];
}

/* ------------------------------------------------------------------ */
/* helpers used to build the parts (drawing coordinates are shared)    */
/* ------------------------------------------------------------------ */

interface BaseBody {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** drawing base for the "sticker" set (body drawn at 14,28 size 92x30) */
const A: BaseBody = { x: 14, y: 28, w: 92, h: 30 };
/** drawing base for the "animals" set (body drawn at 16,24 size 88x34) */
const B: BaseBody = { x: 16, y: 24, w: 88, h: 34 };

function makePart(
  base: BaseBody,
  anchor: BubbleAnchor,
  ox: number,
  oy: number,
  w: number,
  h: number,
  layer: BubbleLayer,
  inner: string,
): BubblePart {
  const ax = anchor === 'tl' || anchor === 'bl' ? base.x : base.x + base.w;
  const ay = anchor === 'tl' || anchor === 'tr' ? base.y : base.y + base.h;
  return {
    anchor,
    x: ox - ax,
    y: oy - ay,
    w,
    h,
    layer,
    svg:
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="' +
      ox + ' ' + oy + ' ' + w + ' ' + h +
      '" width="' + w + '" height="' + h + '">' +
      inner +
      '</svg>',
  };
}

const pA = (
  anchor: BubbleAnchor,
  ox: number,
  oy: number,
  w: number,
  h: number,
  layer: BubbleLayer,
  inner: string,
) => makePart(A, anchor, ox, oy, w, h, layer, inner);

const pB = (
  anchor: BubbleAnchor,
  ox: number,
  oy: number,
  w: number,
  h: number,
  layer: BubbleLayer,
  inner: string,
) => makePart(B, anchor, ox, oy, w, h, layer, inner);

/** dark cartoon outline used by the sticker set */
const OUT = (s: string) =>
  '<g stroke="#4E342E" stroke-width="1.3" stroke-linejoin="round">' + s + '</g>';

const sides = (top = 0, right = 0, bottom = 0, left = 0): Sides => ({
  top,
  right,
  bottom,
  left,
});

const STICKER_BODY = (fill: string, stroke = '#4E342E') => ({
  fill,
  stroke,
  strokeWidth: 1.3,
  radius: 13,
});

const FLAT_BODY = (fill: string) => ({
  fill,
  stroke: null,
  strokeWidth: 0,
  radius: 17,
});

const DARK_TEXT = '#2B1B10';

/* ------------------------------------------------------------------ */
/* the 24 bubbles                                                      */
/* ------------------------------------------------------------------ */

export const BUBBLE_STYLES: BubbleStyle[] = [
  /* 1 ---------------------------------------------------------------- */
  {
    id: 'default',
    name: 'Default',
    body: { fill: '#0095F6', stroke: null, strokeWidth: 0, radius: 18 },
    textColor: '#FFFFFF',
    overhang: sides(),
    pad: sides(),
    parts: [],
  },

  /* ---- sticker set (14) ------------------------------------------- */
  {
    id: 'capybara',
    name: 'Capybara',
    body: STICKER_BODY('#D9A066'),
    textColor: DARK_TEXT,
    overhang: sides(8, 0, 8, 14),
    pad: sides(0, 0, 0, 16),
    parts: [
      pA('tl', 24, 20, 24, 14, 'behind', OUT('<circle cx="30" cy="27" r="4.5" fill="#B8793F"/><circle cx="40" cy="26" r="4" fill="#B8793F"/>')),
      pA('bl', 28, 54, 14, 12, 'behind', OUT('<rect x="30" y="56" width="10" height="7" rx="3" fill="#B8793F"/>')),
      pA('br', 80, 54, 14, 12, 'behind', OUT('<rect x="82" y="56" width="10" height="7" rx="3" fill="#B8793F"/>')),
      pA('tl', 0, 32, 32, 26, 'front', OUT('<rect x="2" y="34" width="26" height="20" rx="9" fill="#C98F55"/><circle cx="8" cy="42" r="1.6" fill="#4E342E" stroke="none"/><circle cx="20" cy="40" r="2" fill="#4E342E" stroke="none"/>')),
    ],
  },
  {
    id: 'frog',
    name: 'Frog',
    body: STICKER_BODY('#4CAF50'),
    textColor: '#10260F',
    overhang: sides(10, 0, 6, 0),
    pad: sides(4, 0, 10, 0),
    strip: { fill: '#FFF59D', stroke: null, left: 8, right: 6, bottom: 3, height: 8, radius: 4 },
    parts: [
      pA('bl', 20, 54, 20, 12, 'behind', OUT('<rect x="22" y="56" width="16" height="6" rx="3" fill="#2E7D32"/>')),
      pA('br', 82, 54, 20, 12, 'behind', OUT('<rect x="84" y="56" width="16" height="6" rx="3" fill="#2E7D32"/>')),
      pA('tl', 20, 18, 36, 16, 'front', OUT('<circle cx="30" cy="26" r="7" fill="#FFFFFF"/><circle cx="30" cy="26" r="3" fill="#212121" stroke="none"/><circle cx="48" cy="26" r="7" fill="#FFFFFF"/><circle cx="48" cy="26" r="3" fill="#212121" stroke="none"/>')),
    ],
  },
  {
    id: 'cat-dog',
    name: 'Cat dog',
    body: STICKER_BODY('#FFF3D6'),
    textColor: DARK_TEXT,
    overhang: sides(15, 0, 0, 0),
    pad: sides(6, 0, 0, 0),
    parts: [
      pA('tl', 16, 13, 28, 26, 'front', OUT('<polygon points="20,28 22,15 30,23" fill="#FFA726"/><polygon points="30,23 38,15 40,28" fill="#FFA726"/><circle cx="30" cy="28" r="9" fill="#FFA726"/><circle cx="27" cy="27" r="1.4" fill="#4E342E" stroke="none"/><circle cx="33" cy="27" r="1.4" fill="#4E342E" stroke="none"/>')),
      pA('tr', 70, 14, 32, 26, 'front', OUT('<ellipse cx="76" cy="26" rx="3.5" ry="7" fill="#78909C"/><ellipse cx="94" cy="26" rx="3.5" ry="7" fill="#78909C"/><circle cx="85" cy="27" r="8.5" fill="#B0BEC5"/><circle cx="82" cy="26" r="1.4" fill="#4E342E" stroke="none"/><circle cx="88" cy="26" r="1.4" fill="#4E342E" stroke="none"/><circle cx="85" cy="30" r="1.8" fill="#4E342E" stroke="none"/>')),
    ],
  },
  {
    id: 'facepalm-cat',
    name: 'Facepalm cat',
    body: STICKER_BODY('#FFFFFF'),
    textColor: DARK_TEXT,
    overhang: sides(9, 0, 0, 2),
    pad: sides(0, 22, 0, 22),
    parts: [
      pA('tr', 80, 30, 26, 18, 'front', OUT('<ellipse cx="96" cy="38" rx="10" ry="8" fill="#37474F" stroke="none"/>')),
      pA('tl', 12, 19, 26, 32, 'front', OUT('<polygon points="15,33 16,21 24,28" fill="#FFFFFF"/><polygon points="24,28 32,22 33,33" fill="#FFFFFF"/><circle cx="24" cy="38" r="11" fill="#FFFFFF"/><ellipse cx="24" cy="38" rx="9" ry="5" fill="#FFE0B2"/><path d="M17 36 v-5 M21 35 v-6 M25 35 v-6 M29 36 v-5" fill="none" stroke-linecap="round"/>')),
    ],
  },
  {
    id: 'heart-frog',
    name: 'Heart frog',
    body: STICKER_BODY('#F8C8DC'),
    textColor: DARK_TEXT,
    overhang: sides(20, 0, 0, 2),
    pad: sides(0, 0, 0, 22),
    parts: [
      pA('tl', 12, 26, 26, 26, 'front', OUT('<circle cx="24" cy="40" r="11" fill="#66BB6A"/><circle cx="19" cy="32" r="4.2" fill="#FFFFFF"/><circle cx="29" cy="32" r="4.2" fill="#FFFFFF"/><circle cx="19" cy="32" r="1.7" fill="#212121" stroke="none"/><circle cx="29" cy="32" r="1.7" fill="#212121" stroke="none"/><path d="M18 44 Q24 49 30 44" fill="none" stroke-linecap="round"/>')),
      pA('tr', 52, 8, 46, 22, 'front', OUT('<path transform="translate(62,22) scale(1.3)" d="M0 4 C-7 -2 -3 -8 0 -3 C3 -8 7 -2 0 4Z" fill="#E53935"/><path transform="translate(86,19)" d="M0 4 C-7 -2 -3 -8 0 -3 C3 -8 7 -2 0 4Z" fill="#E53935"/>')),
    ],
  },
  {
    id: 'pig-shark',
    name: 'Pig shark',
    body: STICKER_BODY('#DDE8FF'),
    textColor: DARK_TEXT,
    overhang: sides(8, 0, 0, 0),
    pad: sides(0, 30, 0, 34),
    parts: [
      pA('tr', 78, 16, 24, 20, 'behind', OUT('<polygon points="80,34 90,20 98,34" fill="#5C8BD9"/>')),
      pA('tl', 12, 22, 34, 34, 'front', OUT('<polygon points="20,36 22,25 29,33" fill="#F8A5B8"/><ellipse cx="28" cy="43" rx="12" ry="8" fill="#F8A5B8"/><ellipse cx="18" cy="44" rx="4.5" ry="3.5" fill="#F06292"/><circle cx="30" cy="40" r="1.5" fill="#4E342E" stroke="none"/>')),
      pA('tr', 72, 36, 34, 20, 'front', OUT('<ellipse cx="88" cy="46" rx="13" ry="7" fill="#5C8BD9"/><ellipse cx="88" cy="49" rx="9" ry="3" fill="#E3EBFA" stroke="none"/><circle cx="80" cy="44" r="1.4" fill="#4E342E" stroke="none"/>')),
    ],
  },
  {
    id: 'tongue-bear',
    name: 'Tongue bear',
    body: STICKER_BODY('#FFD1DC'),
    textColor: DARK_TEXT,
    overhang: sides(8, 0, 0, 8),
    pad: sides(0, 0, 10, 26),
    strip: { fill: '#E53935', stroke: '#4E342E', left: 6, right: 6, bottom: 3, height: 8, radius: 4 },
    parts: [
      pA('tl', 6, 22, 30, 14, 'behind', OUT('<circle cx="12" cy="30" r="4.5" fill="#8D5524"/><circle cx="28" cy="30" r="4.5" fill="#8D5524"/>')),
      pA('tl', 7, 27, 28, 26, 'front', OUT('<circle cx="20" cy="40" r="11" fill="#8D5524"/><ellipse cx="20" cy="45" rx="6" ry="4.5" fill="#F5D7B5"/><circle cx="20" cy="43" r="1.8" fill="#4E342E" stroke="none"/><circle cx="15" cy="37" r="1.4" fill="#212121" stroke="none"/><circle cx="25" cy="37" r="1.4" fill="#212121" stroke="none"/>')),
    ],
  },
  {
    id: 'shiba',
    name: 'Shiba',
    body: STICKER_BODY('#F6C97B'),
    textColor: DARK_TEXT,
    overhang: sides(16, 6, 6, 4),
    pad: sides(0, 26, 0, 0),
    parts: [
      pA('tl', 1, 28, 16, 14, 'behind', OUT('<ellipse cx="9" cy="35" rx="6" ry="5" fill="#F6C97B"/>')),
      pA('br', 72, 52, 28, 12, 'front', OUT('<ellipse cx="80" cy="58" rx="6" ry="3.5" fill="#FFFFFF"/><ellipse cx="92" cy="58" rx="6" ry="3.5" fill="#FFFFFF"/>')),
      pA('tr', 84, 12, 28, 36, 'front', OUT('<polygon points="86,26 88,13 95,21" fill="#F6C97B"/><polygon points="101,21 108,13 110,26" fill="#F6C97B"/><circle cx="98" cy="32" r="11" fill="#F6C97B"/><ellipse cx="98" cy="38" rx="8" ry="5" fill="#FFF3D6"/><circle cx="93" cy="30" r="1.4" fill="#212121" stroke="none"/><circle cx="103" cy="30" r="1.4" fill="#212121" stroke="none"/><circle cx="98" cy="35" r="2" fill="#212121" stroke="none"/>')),
    ],
  },
  {
    id: 'frog-chick',
    name: 'Frog chick',
    body: STICKER_BODY('#BFE6F5'),
    textColor: DARK_TEXT,
    overhang: sides(12, 0, 0, 0),
    pad: sides(0, 0, 0, 0),
    parts: [
      pA('tl', 20, 14, 22, 20, 'behind', OUT('<circle cx="30" cy="24" r="8" fill="#66BB6A"/><circle cx="26" cy="19" r="3" fill="#FFFFFF"/><circle cx="34" cy="19" r="3" fill="#FFFFFF"/>')),
      pA('tr', 78, 16, 26, 18, 'behind', OUT('<circle cx="88" cy="25" r="7" fill="#FFEB3B"/><polygon points="94,26 100,28 94,30" fill="#FF9800"/>')),
      pA('bl', 26, 47, 10, 10, 'front', '<circle cx="30" cy="52" r="2.5" fill="#FFFFFF"/>'),
      pA('br', 86, 48, 10, 10, 'front', '<circle cx="90" cy="53" r="3" fill="#FFFFFF"/>'),
    ],
  },
  {
    id: 'hungry-dog',
    name: 'Hungry dog',
    body: STICKER_BODY('#C84B31'),
    textColor: '#FFFFFF',
    overhang: sides(2, 12, 8, 14),
    pad: sides(0, 0, 0, 30),
    parts: [
      pA('tr', 102, 28, 20, 20, 'behind', OUT('<polygon points="104,36 118,30 116,44" fill="#C84B31"/>')),
      pA('bl', 32, 54, 14, 12, 'behind', OUT('<rect x="34" y="56" width="10" height="7" rx="3" fill="#A8602A"/>')),
      pA('br', 80, 54, 14, 12, 'behind', OUT('<rect x="82" y="56" width="10" height="7" rx="3" fill="#A8602A"/>')),
      pA('tl', 0, 26, 34, 32, 'front', OUT('<ellipse cx="16" cy="40" rx="13" ry="11" fill="#E9A66B"/><ellipse cx="28" cy="34" rx="4" ry="9" fill="#A8602A"/><path d="M3 44 Q10 55 21 46 Z" fill="#7F1D1D"/><circle cx="11" cy="50" r="3" fill="#F06292"/><circle cx="4" cy="38" r="2.5" fill="#212121" stroke="none"/><circle cx="18" cy="36" r="1.8" fill="#212121" stroke="none"/>')),
    ],
  },
  {
    id: 'dino',
    name: 'Dino',
    body: STICKER_BODY('#A8E0E6'),
    textColor: DARK_TEXT,
    overhang: sides(10, 12, 8, 14),
    pad: sides(0, 0, 0, 20),
    parts: [
      pA('tl', 36, 16, 30, 14, 'behind', OUT('<polygon points="39,28 44,18 49,28" fill="#4FA3B0"/><polygon points="53,28 58,18 63,28" fill="#4FA3B0"/>')),
      pA('tr', 64, 16, 30, 14, 'behind', OUT('<polygon points="67,28 72,18 77,28" fill="#4FA3B0"/><polygon points="81,28 86,18 91,28" fill="#4FA3B0"/>')),
      pA('tr', 102, 32, 20, 26, 'behind', OUT('<polygon points="104,34 118,48 104,56" fill="#A8E0E6"/>')),
      pA('bl', 32, 54, 14, 12, 'behind', OUT('<rect x="34" y="56" width="10" height="7" rx="3" fill="#6CC5D1"/>')),
      pA('br', 80, 54, 14, 12, 'behind', OUT('<rect x="82" y="56" width="10" height="7" rx="3" fill="#6CC5D1"/>')),
      pA('tl', 0, 28, 32, 26, 'front', OUT('<rect x="2" y="30" width="26" height="22" rx="9" fill="#6CC5D1"/><circle cx="20" cy="38" r="2.2" fill="#212121" stroke="none"/><circle cx="6" cy="38" r="1.3" fill="#212121" stroke="none"/><polygon points="6,50 9,45 12,50" fill="#FFFFFF"/><polygon points="14,50 17,45 20,50" fill="#FFFFFF"/>')),
    ],
  },
  {
    id: 'dachshund',
    name: 'Dachshund',
    body: STICKER_BODY('#6D4C41', '#2E1E18'),
    textColor: '#FFFFFF',
    overhang: sides(0, 10, 8, 14),
    pad: sides(0, 0, 0, 26),
    parts: [
      pA('tr', 102, 24, 18, 22, 'behind', OUT('<polygon points="104,34 116,27 107,43" fill="#6D4C41"/>')),
      pA('bl', 24, 54, 26, 12, 'behind', OUT('<rect x="26" y="56" width="8" height="8" rx="3" fill="#4E342E"/><rect x="38" y="56" width="8" height="8" rx="3" fill="#4E342E"/>')),
      pA('br', 76, 54, 26, 12, 'behind', OUT('<rect x="78" y="56" width="8" height="8" rx="3" fill="#4E342E"/><rect x="90" y="56" width="8" height="8" rx="3" fill="#4E342E"/>')),
      pA('tl', 0, 29, 30, 26, 'front', OUT('<ellipse cx="14" cy="40" rx="12" ry="9" fill="#8D6E63"/><ellipse cx="5" cy="44" rx="6" ry="4" fill="#A1887F"/><circle cx="2" cy="43" r="2" fill="#212121" stroke="none"/><ellipse cx="22" cy="45" rx="4" ry="8" fill="#4E342E"/><circle cx="14" cy="37" r="1.8" fill="#212121" stroke="none"/>')),
    ],
  },
  {
    id: 'green-frog',
    name: 'Green frog',
    body: STICKER_BODY('#D8E8D0'),
    textColor: DARK_TEXT,
    overhang: sides(4, 0, 0, 6),
    pad: sides(0, 12, 0, 26),
    parts: [
      pA('br', 60, 44, 22, 12, 'front', OUT('<ellipse cx="70" cy="50" rx="9" ry="4" fill="#66BB6A"/>')),
      pA('tr', 90, 34, 14, 14, 'front', OUT('<circle cx="96" cy="40" r="4" fill="#FFD54F"/>')),
      pA('tl', 8, 24, 28, 34, 'front', OUT('<circle cx="22" cy="42" r="12" fill="#43A047"/><circle cx="15" cy="31" r="5" fill="#FFFFFF"/><circle cx="29" cy="31" r="5" fill="#FFFFFF"/><circle cx="15" cy="31" r="2.2" fill="#212121" stroke="none"/><circle cx="29" cy="31" r="2.2" fill="#212121" stroke="none"/><path d="M14 46 Q22 52 30 46" fill="none" stroke-linecap="round"/>')),
    ],
  },
  {
    id: 'screamer',
    name: 'Screamer',
    body: STICKER_BODY('#F48FB1'),
    textColor: DARK_TEXT,
    overhang: sides(10, 12, 4, 0),
    pad: sides(0, 0, 0, 36),
    parts: [
      pA('tr', 48, 16, 26, 14, 'behind', OUT('<polygon points="50,28 60,18 72,28" fill="#F06292"/>')),
      pA('tr', 102, 22, 20, 42, 'behind', OUT('<polygon points="104,34 118,24 118,62 104,52" fill="#F06292"/>')),
      pA('tl', 6, 30, 44, 28, 'front', OUT('<ellipse cx="18" cy="43" rx="10" ry="11" fill="#B71C1C"/><rect x="12" y="33" width="12" height="4" fill="#FFFFFF"/><ellipse cx="18" cy="51" rx="5" ry="3" fill="#F06292"/><path d="M30 33 l6 3 l-6 3" fill="none" stroke-linecap="round"/>')),
    ],
  },

  /* ---- animal set (9) --------------------------------------------- */
  {
    id: 'froggy',
    name: 'Froggy',
    body: FLAT_BODY('#4CAF50'),
    textColor: '#10260F',
    overhang: sides(10, 0, 6, 0),
    pad: sides(4, 0, 0, 0),
    parts: [
      pB('bl', 22, 56, 20, 10, 'behind', '<ellipse cx="32" cy="60" rx="9" ry="3.5" fill="#388E3C"/>'),
      pB('br', 76, 56, 20, 10, 'behind', '<ellipse cx="86" cy="60" rx="9" ry="3.5" fill="#388E3C"/>'),
      pB('tl', 25, 14, 38, 18, 'front', '<circle cx="34" cy="22" r="7" fill="#FFFFFF" stroke="#388E3C" stroke-width="2"/><circle cx="34" cy="22" r="3" fill="#1B3A1E"/><circle cx="54" cy="22" r="7" fill="#FFFFFF" stroke="#388E3C" stroke-width="2"/><circle cx="54" cy="22" r="3" fill="#1B3A1E"/>'),
    ],
  },
  {
    id: 'kitty',
    name: 'Kitty',
    body: FLAT_BODY('#F2A65A'),
    textColor: DARK_TEXT,
    overhang: sides(16, 16, 0, 16),
    pad: sides(3, 0, 0, 20),
    parts: [
      pB('tl', 26, 8, 22, 22, 'behind', '<polygon points="28,28 34,10 46,26" fill="#F2A65A"/><polygon points="32,25 35,16 41,25" fill="#F8BBD0"/>'),
      pB('tr', 58, 8, 22, 22, 'behind', '<polygon points="60,26 72,10 78,28" fill="#F2A65A"/><polygon points="64,25 71,16 74,25" fill="#F8BBD0"/>'),
      pB('tr', 100, 28, 20, 26, 'behind', '<path d="M103 50 Q118 50 114 32" stroke="#F2A65A" stroke-width="6" fill="none" stroke-linecap="round"/>'),
      pB('tr', 58, 24, 30, 14, 'front', '<path d="M62 27 v8 M72 27 v8 M82 27 v8" stroke="#D9833B" stroke-width="3" stroke-linecap="round" fill="none"/>'),
      pB('tl', 0, 34, 36, 22, 'front', '<circle cx="31" cy="38" r="2.2" fill="#3E2723"/><polygon points="15,42 21,42 18,46" fill="#E91E63"/><path d="M12 47 L2 45 M12 50 L2 52" stroke="#8D5A2B" stroke-width="1.2" stroke-linecap="round" fill="none"/>'),
    ],
  },
  {
    id: 'puppy',
    name: 'Puppy',
    body: FLAT_BODY('#C68B59'),
    textColor: DARK_TEXT,
    overhang: sides(10, 20, 4, 12),
    pad: sides(0, 0, 0, 36),
    parts: [
      pB('tr', 100, 14, 22, 30, 'behind', '<path d="M103 38 Q116 30 112 18" stroke="#C68B59" stroke-width="6" fill="none" stroke-linecap="round"/>'),
      pB('tl', 4, 26, 46, 36, 'front', '<ellipse cx="38" cy="40" rx="7" ry="13" fill="#7A4A25"/><ellipse cx="17" cy="44" rx="10" ry="8" fill="#E8C9A0"/><circle cx="10" cy="41" r="3.6" fill="#2B1B10"/><circle cx="29" cy="36" r="2.2" fill="#2B1B10"/><ellipse cx="20" cy="54" rx="3" ry="4" fill="#F06292"/>'),
    ],
  },
  {
    id: 'bunny',
    name: 'Bunny',
    body: FLAT_BODY('#F8BBD0'),
    textColor: DARK_TEXT,
    overhang: sides(28, 12, 0, 0),
    pad: sides(0, 0, 0, 22),
    parts: [
      pB('tl', 30, -4, 34, 32, 'behind', '<ellipse cx="38" cy="13" rx="6" ry="14" fill="#F8BBD0"/><ellipse cx="38" cy="14" rx="3" ry="9" fill="#F48FB1"/><ellipse cx="56" cy="11" rx="6" ry="14" fill="#F8BBD0"/><ellipse cx="56" cy="12" rx="3" ry="9" fill="#F48FB1"/>'),
      pB('tr', 96, 36, 20, 20, 'behind', '<circle cx="106" cy="46" r="8" fill="#FFFFFF" stroke="#F48FB1" stroke-width="1"/>'),
      pB('tl', 14, 32, 24, 22, 'front', '<circle cx="30" cy="37" r="2.2" fill="#5D4037"/><circle cx="19" cy="42" r="2.4" fill="#E91E63"/><circle cx="28" cy="47" r="3" fill="#F48FB1"/>'),
    ],
  },
  {
    id: 'panda',
    name: 'Panda',
    body: { fill: '#FFFFFF', stroke: '#607D8B', strokeWidth: 1.5, radius: 17 },
    textColor: '#1F2A30',
    overhang: sides(9, 0, 8, 4),
    pad: sides(0, 0, 0, 24),
    parts: [
      pB('tl', 24, 15, 38, 16, 'behind', '<circle cx="32" cy="24" r="7" fill="#263238"/><circle cx="54" cy="24" r="7" fill="#263238"/>'),
      pB('bl', 28, 54, 18, 12, 'behind', '<rect x="30" y="56" width="14" height="8" rx="4" fill="#263238"/>'),
      pB('br', 74, 54, 18, 12, 'behind', '<rect x="76" y="56" width="14" height="8" rx="4" fill="#263238"/>'),
      pB('tl', 8, 30, 30, 20, 'front', '<ellipse cx="29" cy="38" rx="6" ry="5" fill="#263238"/><circle cx="29" cy="37" r="1.6" fill="#FFFFFF"/><circle cx="15" cy="43" r="3.2" fill="#263238"/>'),
    ],
  },
  {
    id: 'ducky',
    name: 'Ducky',
    body: FLAT_BODY('#FFD54F'),
    textColor: DARK_TEXT,
    overhang: sides(12, 0, 10, 16),
    pad: sides(0, 0, 0, 26),
    parts: [
      pB('bl', 24, 56, 18, 12, 'behind', '<polygon points="26,66 33,58 40,66" fill="#FF9800"/>'),
      pB('br', 70, 56, 18, 12, 'behind', '<polygon points="72,66 79,58 86,66" fill="#FF9800"/>'),
      pB('tl', 32, 12, 18, 16, 'behind', '<path d="M36 25 Q37 14 44 19" stroke="#FFD54F" stroke-width="4" fill="none" stroke-linecap="round"/>'),
      pB('tl', 0, 32, 36, 24, 'front', '<ellipse cx="12" cy="42" rx="11" ry="5" fill="#FF9800"/><ellipse cx="11" cy="48" rx="9" ry="3.5" fill="#F57C00"/><circle cx="30" cy="36" r="2.4" fill="#3E2723"/>'),
    ],
  },
  {
    id: 'piggy',
    name: 'Piggy',
    body: FLAT_BODY('#F8A5B8'),
    textColor: DARK_TEXT,
    overhang: sides(15, 12, 6, 12),
    pad: sides(0, 0, 0, 26),
    parts: [
      pB('tl', 32, 9, 20, 20, 'behind', '<polygon points="34,27 38,11 50,26" fill="#F06292"/>'),
      pB('tr', 56, 9, 18, 20, 'behind', '<polygon points="58,26 68,11 72,27" fill="#F06292"/>'),
      pB('tr', 100, 32, 16, 18, 'behind', '<path d="M103 46 Q114 44 112 38 Q110 33 106 38" stroke="#F06292" stroke-width="3" fill="none" stroke-linecap="round"/>'),
      pB('bl', 26, 55, 16, 10, 'behind', '<ellipse cx="34" cy="60" rx="7" ry="4" fill="#F06292"/>'),
      pB('br', 76, 55, 16, 10, 'behind', '<ellipse cx="84" cy="60" rx="7" ry="4" fill="#F06292"/>'),
      pB('tl', 4, 32, 34, 20, 'front', '<ellipse cx="14" cy="42" rx="9" ry="8" fill="#F06292"/><circle cx="11" cy="42" r="1.5" fill="#AD1457"/><circle cx="17" cy="42" r="1.5" fill="#AD1457"/><circle cx="31" cy="36" r="2.2" fill="#4A1428"/>'),
    ],
  },
  {
    id: 'foxy',
    name: 'Foxy',
    body: FLAT_BODY('#FF8A3D'),
    textColor: DARK_TEXT,
    overhang: sides(18, 20, 0, 10),
    pad: sides(0, 0, 0, 28),
    parts: [
      pB('tl', 26, 6, 22, 24, 'behind', '<polygon points="28,28 34,8 46,26" fill="#FF8A3D"/><polygon points="33,26 35,15 41,25" fill="#3E2723"/>'),
      pB('tr', 56, 6, 22, 24, 'behind', '<polygon points="58,26 68,8 76,28" fill="#FF8A3D"/><polygon points="63,25 68,15 72,26" fill="#3E2723"/>'),
      pB('tr', 100, 38, 24, 18, 'behind', '<ellipse cx="110" cy="46" rx="9" ry="6" fill="#FF8A3D"/><ellipse cx="116" cy="47" rx="4" ry="4" fill="#FFF3E0"/>'),
      pB('tl', 6, 32, 30, 22, 'front', '<ellipse cx="19" cy="45" rx="11" ry="8" fill="#FFF3E0"/><circle cx="10" cy="43" r="2.6" fill="#212121"/><circle cx="31" cy="36" r="2.2" fill="#212121"/>'),
    ],
  },
  {
    id: 'penguin',
    name: 'Penguin',
    body: FLAT_BODY('#2C3E66'),
    textColor: '#FFFFFF',
    overhang: sides(0, 0, 6, 13),
    pad: sides(0, 0, 0, 28),
    parts: [
      pB('bl', 26, 55, 20, 10, 'behind', '<ellipse cx="36" cy="60" rx="8" ry="3.5" fill="#FFA726"/>'),
      pB('br', 74, 55, 20, 10, 'behind', '<ellipse cx="84" cy="60" rx="8" ry="3.5" fill="#FFA726"/>'),
      pB('tl', 0, 28, 36, 26, 'front', '<circle cx="30" cy="35" r="3.4" fill="#FFFFFF"/><circle cx="30" cy="35" r="1.6" fill="#111111"/><polygon points="16,38 3,43 16,48" fill="#FFA726"/>'),
    ],
  },
];

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */

export const DEFAULT_BUBBLE_ID = 'default';

export const BUBBLE_IDS: string[] = BUBBLE_STYLES.map((b) => b.id);

export function isValidBubbleId(id: unknown): id is string {
  return typeof id === 'string' && BUBBLE_IDS.indexOf(id) !== -1;
}

export function getBubbleStyle(id: string | null | undefined): BubbleStyle {
  const found = BUBBLE_STYLES.find((b) => b.id === id);
  return found || BUBBLE_STYLES[0];
}

/**
 * CSS (as a plain object) that positions one part inside the bubble wrapper.
 * The wrapper must be position:relative and wrap the body div exactly
 * (the same box as the body), parts are position:absolute children.
 */
export function partCss(part: BubblePart): Record<string, string> {
  const css: Record<string, string> = {
    position: 'absolute',
    width: part.w + 'px',
    height: part.h + 'px',
    pointerEvents: 'none',
  };
  if (part.anchor === 'tl' || part.anchor === 'bl') {
    css.left = part.x + 'px';
  } else {
    css.right = -(part.x + part.w) + 'px';
  }
  if (part.anchor === 'tl' || part.anchor === 'tr') {
    css.top = part.y + 'px';
  } else {
    css.bottom = -(part.y + part.h) + 'px';
  }
  return css;
}

/** data URI for <img src=...> (static strings, safe to use directly) */
export function partDataUri(part: BubblePart): string {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(part.svg);
}

/** CSS (plain object) for the optional strip inside the body */
export function stripCss(strip: BubbleStrip): Record<string, string> {
  return {
    position: 'absolute',
    left: strip.left + 'px',
    right: strip.right + 'px',
    bottom: strip.bottom + 'px',
    height: strip.height + 'px',
    borderRadius: strip.radius + 'px',
    background: strip.fill,
    border: strip.stroke ? '1.3px solid ' + strip.stroke : 'none',
    boxSizing: 'border-box',
    pointerEvents: 'none',
  };
}
