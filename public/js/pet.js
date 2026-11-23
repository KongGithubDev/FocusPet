/**
 * Hand-drawn SVG pets. Everything is generated from the species id + mood so a pet
 * always looks the same, at any size, with zero image assets.
 */

const PALETTE = {
  cat: { body: '#FFD9BE', shade: '#FFC49A', inner: '#FFB4A2', accent: '#E8875B' },
  bunny: { body: '#FFF3F5', shade: '#FFDFE6', inner: '#FFC2CE', accent: '#F09AAE' },
  fox: { body: '#FFC48F', shade: '#F2A96B', inner: '#FFE0C9', accent: '#D9713F' },
  penguin: { body: '#E9EEF8', shade: '#D2DCEC', inner: '#FFFFFF', accent: '#FFB03B' },
  frog: { body: '#B9E88C', shade: '#9ED96F', inner: '#E8F9D6', accent: '#6FAF3F' },
  dragon: { body: '#CDBFFF', shade: '#B3A2F5', inner: '#FFF0C9', accent: '#7E68D6' },
};

export const SPECIES_META = {
  cat: { name: 'แมวน้อย', emoji: '🐱' },
  bunny: { name: 'กระต่าย', emoji: '🐰' },
  fox: { name: 'จิ้งจอก', emoji: '🦊' },
  penguin: { name: 'เพนกวิน', emoji: '🐧' },
  frog: { name: 'กบเขียว', emoji: '🐸' },
  dragon: { name: 'มังกรจิ๋ว', emoji: '🐲' },
};

export function moodOf(pet) {
  if (!pet) return 'ok';
  if (pet.happiness >= 65 && pet.fullness >= 35) return 'happy';
  if (pet.happiness < 32 || pet.fullness < 18) return 'sad';
  return 'ok';
}

function ears(species, p) {
  switch (species) {
    case 'cat':
      return `
        <path d="M63 60 L54 20 L92 40 Z" fill="${p.body}" stroke="${p.shade}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M69 52 L64 30 L84 42 Z" fill="${p.inner}"/>
        <path d="M137 60 L146 20 L108 40 Z" fill="${p.body}" stroke="${p.shade}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M131 52 L136 30 L116 42 Z" fill="${p.inner}"/>`;
    case 'bunny':
      return `
        <ellipse cx="76" cy="26" rx="12" ry="31" transform="rotate(-11 76 26)" fill="${p.body}" stroke="${p.shade}" stroke-width="2"/>
        <ellipse cx="76" cy="27" rx="6" ry="21" transform="rotate(-11 76 27)" fill="${p.inner}"/>
        <ellipse cx="124" cy="26" rx="12" ry="31" transform="rotate(11 124 26)" fill="${p.body}" stroke="${p.shade}" stroke-width="2"/>
        <ellipse cx="124" cy="27" rx="6" ry="21" transform="rotate(11 124 27)" fill="${p.inner}"/>`;
    case 'fox':
      return `
        <path d="M60 62 L44 14 L94 36 Z" fill="${p.body}" stroke="${p.shade}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M56 40 L48 22 L72 34 Z" fill="${p.accent}"/>
        <path d="M140 62 L156 14 L106 36 Z" fill="${p.body}" stroke="${p.shade}" stroke-width="2" stroke-linejoin="round"/>
        <path d="M144 40 L152 22 L128 34 Z" fill="${p.accent}"/>
        <ellipse cx="100" cy="46" rx="16" ry="10" fill="${p.inner}" opacity="0.85"/>`;
    case 'penguin':
      return `<path d="M100 40 C86 40 78 50 78 60 L122 60 C122 50 114 40 100 40 Z" fill="${p.body}"/>`;
    case 'frog':
      return `
        <circle cx="74" cy="46" r="21" fill="${p.body}" stroke="${p.shade}" stroke-width="2"/>
        <circle cx="126" cy="46" r="21" fill="${p.body}" stroke="${p.shade}" stroke-width="2"/>
        <circle cx="74" cy="46" r="12" fill="#FFFFFF"/>
        <circle cx="126" cy="46" r="12" fill="#FFFFFF"/>
        <circle cx="74" cy="48" r="6" fill="#3A3550"/>
        <circle cx="126" cy="48" r="6" fill="#3A3550"/>
        <circle cx="76" cy="45" r="2" fill="#FFFFFF"/>
        <circle cx="128" cy="45" r="2" fill="#FFFFFF"/>`;
    case 'dragon':
      return `
        <path d="M72 40 C64 26 62 18 68 10 C74 20 80 26 86 30 Z" fill="${p.accent}"/>
        <path d="M128 40 C136 26 138 18 132 10 C126 20 120 26 114 30 Z" fill="${p.accent}"/>
        <path d="M100 34 L92 20 L100 24 L108 20 Z" fill="${p.accent}"/>
        <path d="M84 56 q16 12 32 0" stroke="${p.accent}" stroke-width="3" fill="none" opacity="0.35" stroke-linecap="round"/>`;
    default:
      return '';
  }
}

function tail(species, p) {
  switch (species) {
    case 'cat':
      return `<path d="M158 132 C182 128 184 104 168 100" stroke="${p.body}" stroke-width="11" fill="none" stroke-linecap="round"/>
              <path d="M158 132 C182 128 184 104 168 100" stroke="${p.shade}" stroke-width="3" fill="none" stroke-linecap="round" opacity="0.5"/>`;
    case 'bunny':
      return `<circle cx="156" cy="140" r="16" fill="${p.body}" stroke="${p.shade}" stroke-width="2"/>`;
    case 'fox':
      return `<path d="M152 138 C186 132 186 96 166 88 C176 108 166 122 150 124 Z" fill="${p.body}" stroke="${p.shade}" stroke-width="2" stroke-linejoin="round"/>
              <path d="M166 90 C172 100 170 112 162 118" stroke="${p.accent}" stroke-width="3" fill="none" opacity="0.6" stroke-linecap="round"/>`;
    case 'penguin':
      return `
        <ellipse cx="48" cy="132" rx="10" ry="20" transform="rotate(12 48 132)" fill="${p.shade}"/>
        <ellipse cx="152" cy="132" rx="10" ry="20" transform="rotate(-12 152 132)" fill="${p.shade}"/>`;
    case 'dragon':
      return `<path d="M148 140 C178 144 180 116 164 112 C172 126 162 134 148 132 Z" fill="${p.accent}" opacity="0.55"/>`;
    default:
      return '';
  }
}

function face(species, mood, p) {
  const happy = mood === 'happy';
  const sad = mood === 'sad';
  const eyes =
    species === 'frog'
      ? ''
      : happy
        ? `<path d="M77 90 q7 -8 14 0" stroke="#3A3550" stroke-width="3.6" fill="none" stroke-linecap="round"/>
           <path d="M109 90 q7 -8 14 0" stroke="#3A3550" stroke-width="3.6" fill="none" stroke-linecap="round"/>`
        : `<g class="blink">
             <ellipse cx="84" cy="90" rx="5.4" ry="6.4" fill="#3A3550"/>
             <ellipse cx="116" cy="90" rx="5.4" ry="6.4" fill="#3A3550"/>
             <circle cx="86" cy="88" r="1.8" fill="#FFFFFF"/>
             <circle cx="118" cy="88" r="1.8" fill="#FFFFFF"/>
           </g>`;

  const mouth =
    species === 'penguin'
      ? `<path d="M92 104 L108 104 L100 116 Z" fill="${p.accent}" stroke="#E09A2B" stroke-width="1.5" stroke-linejoin="round"/>`
      : sad
        ? `<path class="pet-mouth" d="M91 110 q9 -7 18 0" stroke="#3A3550" stroke-width="3" fill="none" stroke-linecap="round"/>`
        : `<path class="pet-mouth" d="M91 105 q9 9 18 0" stroke="#3A3550" stroke-width="3" fill="none" stroke-linecap="round"/>`;

  const beakEyes =
    species === 'penguin'
      ? `<ellipse cx="84" cy="88" rx="4.6" ry="5.6" fill="#3A3550"/><ellipse cx="116" cy="88" rx="4.6" ry="5.6" fill="#3A3550"/>`
      : '';

  return `
    ${eyes || beakEyes}
    <ellipse cx="68" cy="100" rx="8" ry="5" fill="#FF9EB5" opacity="0.45"/>
    <ellipse cx="132" cy="100" rx="8" ry="5" fill="#FF9EB5" opacity="0.45"/>
    ${mouth}
    ${
      species === 'cat'
        ? `<g stroke="#3A3550" stroke-width="1.6" opacity="0.45" stroke-linecap="round">
             <path d="M56 96 L40 92"/><path d="M56 102 L40 104"/>
             <path d="M144 96 L160 92"/><path d="M144 102 L160 104"/>
           </g>`
        : ''
    }
    ${
      species === 'dragon'
        ? `<g fill="${p.inner}" opacity="0.9">
             <circle cx="60" cy="108" r="2.6"/><circle cx="140" cy="108" r="2.6"/><circle cx="100" cy="70" r="2.2"/>
           </g>`
        : ''
    }`;
}

/**
 * @param {string} species
 * @param {{ mood?: 'happy'|'ok'|'sad', level?: number, className?: string }} opts
 */
export function renderPet(species, { mood = 'ok', level = 1, className = 'pet-svg' } = {}) {
  const p = PALETTE[species] ?? PALETTE.cat;
  const sad = mood === 'sad';
  const crown =
    level >= 8
      ? `<g><path d="M78 48 L84 34 L92 44 L100 30 L108 44 L116 34 L122 48 Z" fill="#FFD469" stroke="#E0AC3C" stroke-width="2" stroke-linejoin="round"/>
         <circle cx="100" cy="30" r="3" fill="#FF8B7B"/></g>`
      : '';
  const scarf =
    level >= 5
      ? `<g><path d="M66 118 q34 16 68 0 l4 14 q-38 18 -76 0 Z" fill="#FF9E9E"/>
         <path d="M124 130 q10 6 8 22 l-14 -6 Z" fill="#FF8B8B"/></g>`
      : '';

  return `<svg viewBox="0 0 200 186" class="${className} ${sad ? 'is-sad' : ''}" role="img" aria-label="${
    SPECIES_META[species]?.name ?? 'สัตว์เลี้ยง'
  }">
    <ellipse cx="100" cy="172" rx="50" ry="8" fill="#3A3550" opacity="0.12"/>
    ${tail(species, p)}
    ${ears(species, p)}
    <ellipse cx="100" cy="140" rx="50" ry="33" fill="${p.body}" stroke="${p.shade}" stroke-width="2.5"/>
    <circle cx="100" cy="88" r="48" fill="${p.body}" stroke="${p.shade}" stroke-width="2.5"/>
    ${
      species === 'penguin'
        ? `<ellipse cx="100" cy="130" rx="33" ry="34" fill="${p.inner}"/>
           <ellipse cx="100" cy="92" rx="34" ry="34" fill="${p.inner}"/>`
        : `<ellipse cx="100" cy="134" rx="27" ry="22" fill="${p.inner}" opacity="0.65"/>`
    }
    ${face(species, mood, p)}
    ${scarf}
    ${crown}
    ${
      sad
        ? `<g fill="#A9D6FF" opacity="0.85"><path d="M62 78 c6 10 8 13 8 16 a8 8 0 0 1 -16 0 c0 -3 2 -6 8 -16 Z"/></g>`
        : ''
    }
  </svg>`;
}

/** Tiny bottle icon used in lists and pills. */
export function bottleIcon(size = 18) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" aria-hidden="true">
    <rect x="9" y="2" width="6" height="4" rx="1.4" fill="#E8B455"/>
    <path d="M9.5 6h5l1.6 3.2c.3.6.4 1.2.4 1.9V19a3 3 0 0 1-3 3h-3a3 3 0 0 1-3-3v-7.9c0-.7.1-1.3.4-1.9L9.5 6Z" fill="#FFE9A8" stroke="#D9A94A" stroke-width="1.3"/>
    <path d="M7 13.5h10V19a3 3 0 0 1-3 3h-4a3 3 0 0 1-3-3v-5.5Z" fill="#FFC9B6"/>
  </svg>`;
}
