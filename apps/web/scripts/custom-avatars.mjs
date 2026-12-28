// Handcrafted creative vector avatars (128x128 viewBox, zero external URLs or scripts).
// Imported by scripts/build-avatars.mjs to write public/avatars/<id>.svg.

function wrap(bgDefs, bgShapes, body) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" fill="none"><defs><clipPath id="c"><circle cx="64" cy="64" r="64"/></clipPath>${bgDefs}</defs><g clip-path="url(#c)">${bgShapes}${body}</g></svg>`;
}

function grad(id, c1, c2, x1 = "15%", y1 = "10%", x2 = "85%", y2 = "92%") {
  return `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></linearGradient>`;
}

function rgrad(id, c1, c2, cx = "50%", cy = "40%", r = "65%") {
  return `<radialGradient id="${id}" cx="${cx}" cy="${cy}" r="${r}"><stop offset="0%" stop-color="${c1}"/><stop offset="100%" stop-color="${c2}"/></radialGradient>`;
}

export const CUSTOM_AVATARS = {
  crown: wrap(
    `${rgrad("bg", "#7b1e3a", "#260814", "50%", "35%", "70%")}${grad("g", "#fff0a6", "#d98b1c", "20%", "0%", "80%", "100%")}${grad("l", "#38bdf8", "#0f172a", "0%", "0%", "100%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="26" cy="28" r="2.2" fill="#ffe89c" opacity=".8"/><circle cx="103" cy="24" r="2.6" fill="#ffe89c" opacity=".85"/><path d="M104 42l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#ffe89c" opacity=".9"/>`,
    `<path d="M22 76L18 36l24 18 22-30 22 30 24-18-4 40z" fill="url(#g)" stroke="#8c4e08" stroke-width="3" stroke-linejoin="round"/>` +
      `<rect x="22" y="72" width="84" height="15" rx="6" fill="#e69e24" stroke="#8c4e08" stroke-width="3"/>` +
      `<circle cx="18" cy="34" r="5" fill="#fff2b2" stroke="#8c4e08" stroke-width="2.5"/><circle cx="64" cy="22" r="6" fill="#fff2b2" stroke="#8c4e08" stroke-width="2.5"/><circle cx="110" cy="34" r="5" fill="#fff2b2" stroke="#8c4e08" stroke-width="2.5"/>` +
      `<circle cx="64" cy="54" r="5" fill="#e11d48"/><circle cx="40" cy="60" r="3.8" fill="#10b981"/><circle cx="88" cy="60" r="3.8" fill="#38bdf8"/>` +
      `<rect x="24" y="64" width="35" height="22" rx="7" fill="url(#l)" stroke="#111827" stroke-width="3.5"/>` +
      `<rect x="69" y="64" width="35" height="22" rx="7" fill="url(#l)" stroke="#111827" stroke-width="3.5"/>` +
      `<path d="M59 71h10" stroke="#fde047" stroke-width="4" stroke-linecap="round"/>` +
      `<path d="M31 70l9 10M39 68l7 8M76 70l9 10M84 68l7 8" stroke="#fff" stroke-width="2.4" stroke-linecap="round" opacity=".55"/>` +
      `<path d="M51 98c7 8 19 8 26 0" stroke="#ffe599" stroke-width="4.5" stroke-linecap="round"/>`
  ),

  joker: wrap(
    `${rgrad("bg", "#5b21b6", "#1e0b36", "50%", "38%", "70%")}${grad("face", "#fffbeb", "#e7e5e4", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><path d="M22 28l6-6 6 6-6 6zM96 34l5-5 5 5-5 5z" fill="#facc15" opacity=".45"/>`,
    `<path d="M64 46C46 18 16 20 14 48c12-6 24-2 32 10z" fill="#db2777" stroke="#1f1135" stroke-width="3" stroke-linejoin="round"/>` +
      `<path d="M64 46C82 18 112 20 114 48c-12-6-24-2-32 10z" fill="#7c3aed" stroke="#1f1135" stroke-width="3" stroke-linejoin="round"/>` +
      `<path d="M46 50c6-24 30-24 36 0z" fill="#f59e0b" stroke="#1f1135" stroke-width="3"/>` +
      `<circle cx="14" cy="49" r="6.5" fill="#fde047" stroke="#1f1135" stroke-width="2.5"/>` +
      `<circle cx="114" cy="49" r="6.5" fill="#fde047" stroke="#1f1135" stroke-width="2.5"/>` +
      `<circle cx="64" cy="24" r="6" fill="#fde047" stroke="#1f1135" stroke-width="2.5"/>` +
      `<ellipse cx="64" cy="79" rx="34" ry="33" fill="url(#face)" stroke="#1f1135" stroke-width="3.5"/>` +
      `<path d="M44 63l7 9-7 9-7-9z" fill="#7c3aed"/><path d="M84 63l7 9-7 9-7-9z" fill="#db2777"/>` +
      `<circle cx="44" cy="72" r="3.4" fill="#fff"/><circle cx="84" cy="72" r="3.4" fill="#fff"/>` +
      `<circle cx="64" cy="80" r="4.5" fill="#e11d48"/>` +
      `<path d="M44 91c6 12 34 12 40 0-8 5-32 5-40 0z" fill="#be123c" stroke="#1f1135" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<path d="M36 59c5-4 12-4 16 0M76 59c4-4 11-4 16 0" stroke="#1f1135" stroke-width="3" stroke-linecap="round"/>`
  ),

  cat: wrap(
    `${grad("bg", "#fb7185", "#f59e0b")}${grad("fur", "#ff9f43", "#e66724", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="64" cy="64" r="54" fill="#fff" opacity=".1"/>`,
    `<path d="M26 56L22 20l28 18zM102 56l4-36-28 18z" fill="url(#fur)" stroke="#7c2d12" stroke-width="3" stroke-linejoin="round"/>` +
      `<path d="M29 48l-2-19 16 11zM99 48l2-19-16 11z" fill="#fda4af"/>` +
      `<ellipse cx="64" cy="75" rx="41" ry="36" fill="url(#fur)" stroke="#7c2d12" stroke-width="3.5"/>` +
      `<path d="M58 40v12M64 39v14M70 40v12" stroke="#b45309" stroke-width="4" stroke-linecap="round"/>` +
      `<ellipse cx="64" cy="88" rx="22" ry="15" fill="#fff7ed"/>` +
      `<path d="M22 60h84v10H96v9H72v-9H56v9H32v-9H22z" fill="#111827"/>` +
      `<rect x="35" y="64" width="6" height="5" fill="#fff"/><rect x="42" y="68" width="5" height="4" fill="#fff" opacity=".8"/>` +
      `<rect x="75" y="64" width="6" height="5" fill="#fff"/><rect x="82" y="68" width="5" height="4" fill="#fff" opacity=".8"/>` +
      `<path d="M59 83h10l-5 6z" fill="#fb7185"/>` +
      `<path d="M54 92c3 4 7 4 10 0 3 4 7 4 10 0" stroke="#7c2d12" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="M18 82l16 3M18 90l16-1M110 82l-16 3M110 90l-16-1" stroke="#7c2d12" stroke-width="2.5" stroke-linecap="round"/>`
  ),

  fox: wrap(
    `${grad("bg", "#0f766e", "#1e1b4b")}${grad("fur", "#fb923c", "#c2410c", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="24" cy="26" r="2" fill="#67e8f9"/><circle cx="105" cy="30" r="2.5" fill="#67e8f9"/><circle cx="98" cy="18" r="1.5" fill="#fff"/>`,
    `<path d="M26 60L18 16l34 24zM102 60l8-44-34 24z" fill="url(#fur)" stroke="#431407" stroke-width="3" stroke-linejoin="round"/>` +
      `<path d="M22 30l-4-14 14 10zM106 30l4-14-14 10z" fill="#1c1917"/>` +
      `<path d="M30 52l-4-22 18 14zM98 52l4-22-18 14z" fill="#ffedd5"/>` +
      `<path d="M23 68c0-22 18-34 41-34s41 12 41 34c0 22-22 42-41 44-19-2-41-22-41-44z" fill="url(#fur)" stroke="#431407" stroke-width="3.5"/>` +
      `<path d="M25 74c12-4 22 4 39 14 17-10 27-18 39-14-3 18-22 35-39 38-17-3-36-20-39-38z" fill="#fff7ed"/>` +
      `<circle cx="47" cy="68" r="7" fill="#1c1917"/><circle cx="45" cy="65" r="2.6" fill="#fde047"/>` +
      `<path d="M74 68c4-5 11-5 15 0" stroke="#1c1917" stroke-width="4" stroke-linecap="round"/>` +
      `<path d="M31 79l10-2M33 85l9-2M97 79l-10-2M95 85l-9-2" stroke="#22d3ee" stroke-width="2.6" stroke-linecap="round"/>` +
      `<ellipse cx="64" cy="88" rx="6" ry="4.5" fill="#1c1917"/>` +
      `<path d="M55 96c5 5 13 5 18 0" stroke="#431407" stroke-width="3" stroke-linecap="round"/>`
  ),

  frog: wrap(
    `${rgrad("bg", "#2dd4bf", "#064e3b", "50%", "35%", "72%")}${grad("skin", "#4ade80", "#16a34a", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="24" cy="96" r="16" fill="#10b981" opacity=".25"/><circle cx="106" cy="36" r="12" fill="#a7f3d0" opacity=".2"/>`,
    `<path d="M51 36l4-16 9 8 9-8 4 16z" fill="#facc15" stroke="#854d0e" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<circle cx="40" cy="48" r="18" fill="url(#skin)" stroke="#14532d" stroke-width="3.5"/>` +
      `<circle cx="88" cy="48" r="18" fill="url(#skin)" stroke="#14532d" stroke-width="3.5"/>` +
      `<ellipse cx="64" cy="79" rx="45" ry="33" fill="url(#skin)" stroke="#14532d" stroke-width="3.5"/>` +
      `<ellipse cx="64" cy="92" rx="33" ry="18" fill="#bbf7d0"/>` +
      `<circle cx="40" cy="48" r="11.5" fill="#fff"/><circle cx="88" cy="48" r="11.5" fill="#fff"/>` +
      `<circle cx="43" cy="49" r="6" fill="#0f172a"/><circle cx="85" cy="49" r="6" fill="#0f172a"/>` +
      `<circle cx="45" cy="46" r="2.2" fill="#fff"/><circle cx="87" cy="46" r="2.2" fill="#fff"/>` +
      `<ellipse cx="32" cy="79" rx="7" ry="4.5" fill="#fb7185" opacity=".65"/><ellipse cx="96" cy="79" rx="7" ry="4.5" fill="#fb7185" opacity=".65"/>` +
      `<circle cx="58" cy="72" r="2" fill="#14532d"/><circle cx="70" cy="72" r="2" fill="#14532d"/>` +
      `<path d="M36 82c12 14 44 14 56 0" stroke="#14532d" stroke-width="4" stroke-linecap="round"/>`
  ),

  ghost: wrap(
    `${rgrad("bg", "#4338ca", "#0f172a", "50%", "35%", "72%")}${grad("boo", "#ecfeff", "#99f6e4", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="22" cy="34" r="2.2" fill="#fde68a"/><circle cx="104" cy="44" r="2" fill="#fde68a"/><circle cx="96" cy="22" r="1.5" fill="#fff"/>`,
    `<path d="M30 74c0-25 14-40 34-40s34 15 34 40v35c-7-7-12-7-17 0-6-7-11-7-17 0-6-7-11-7-17 0-5-7-10-7-17 0z" fill="url(#boo)" stroke="#0f766e" stroke-width="3" stroke-linejoin="round"/>` +
      `<g transform="rotate(-12 68 30)"><rect x="46" y="12" width="32" height="22" rx="4" fill="#1e293b" stroke="#0f172a" stroke-width="2.5"/><rect x="46" y="27" width="32" height="5" fill="#facc15"/><rect x="38" y="32" width="48" height="6" rx="3" fill="#1e293b" stroke="#0f172a" stroke-width="2.5"/></g>` +
      `<circle cx="51" cy="68" r="7.5" fill="#0f172a"/><circle cx="77" cy="68" r="7.5" fill="#0f172a"/>` +
      `<circle cx="49" cy="65" r="2.6" fill="#fff"/><circle cx="75" cy="65" r="2.6" fill="#fff"/>` +
      `<circle cx="53" cy="70" r="1.4" fill="#67e8f9"/><circle cx="79" cy="70" r="1.4" fill="#67e8f9"/>` +
      `<ellipse cx="40" cy="79" rx="6" ry="3.5" fill="#f472b6" opacity=".6"/><ellipse cx="88" cy="79" rx="6" ry="3.5" fill="#f472b6" opacity=".6"/>` +
      `<ellipse cx="64" cy="82" rx="5.5" ry="6.5" fill="#0f172a"/>`
  ),

  alien: wrap(
    `${rgrad("bg", "#9333ea", "#1e1b4b", "50%", "35%", "72%")}${grad("skin", "#bef264", "#4d7c0f", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="20" cy="30" r="2" fill="#e9d5ff"/><circle cx="108" cy="28" r="2.5" fill="#67e8f9"/><circle cx="106" cy="86" r="1.8" fill="#fde047"/><circle cx="22" cy="82" r="1.5" fill="#fff"/>`,
    `<path d="M46 38L34 18M82 38l12-20" stroke="#84cc16" stroke-width="4.5" stroke-linecap="round"/>` +
      `<circle cx="33" cy="17" r="6" fill="#22d3ee" stroke="#164e63" stroke-width="2"/><circle cx="95" cy="17" r="6" fill="#22d3ee" stroke="#164e63" stroke-width="2"/>` +
      `<path d="M26 64c0-24 16-36 38-36s38 12 38 36c0 24-18 46-38 46S26 88 26 64z" fill="url(#skin)" stroke="#365314" stroke-width="3.5"/>` +
      `<ellipse cx="46" cy="68" rx="13" ry="17" transform="rotate(-18 46 68)" fill="#090d16"/>` +
      `<ellipse cx="82" cy="68" rx="13" ry="17" transform="rotate(18 82 68)" fill="#090d16"/>` +
      `<ellipse cx="42" cy="62" rx="3.5" ry="5.5" transform="rotate(-18 42 62)" fill="#fff" opacity=".85"/>` +
      `<ellipse cx="78" cy="62" rx="3.5" ry="5.5" transform="rotate(18 78 62)" fill="#fff" opacity=".85"/>` +
      `<circle cx="49" cy="74" r="1.8" fill="#38bdf8"/><circle cx="85" cy="74" r="1.8" fill="#38bdf8"/>` +
      `<path d="M55 93c5 5 13 5 18 0" stroke="#365314" stroke-width="3.5" stroke-linecap="round"/>`
  ),

  dino: wrap(
    `${grad("bg", "#f59e0b", "#0f766e")}${grad("d", "#34d399", "#059669", "40%", "0%", "60%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/>`,
    `<path d="M44 37l-14-12 4 19zM60 30l-4-16 14 14zM77 32l8-14 3 19z" fill="#facc15" stroke="#854d0e" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<path d="M28 66c0-23 16-39 38-39 24 0 38 14 38 35 0 11-5 19-12 24v26H38V92c-6-6-10-15-10-26z" fill="url(#d)" stroke="#064e3b" stroke-width="3.5" stroke-linejoin="round"/>` +
      `<path d="M44 96h40v18H44z" fill="#a7f3d0"/>` +
      `<circle cx="48" cy="57" r="7.5" fill="#fff"/><circle cx="80" cy="57" r="7.5" fill="#fff"/>` +
      `<circle cx="50" cy="57" r="4.2" fill="#0f172a"/><circle cx="82" cy="57" r="4.2" fill="#0f172a"/>` +
      `<circle cx="51.5" cy="55" r="1.6" fill="#fff"/><circle cx="83.5" cy="55" r="1.6" fill="#fff"/>` +
      `<circle cx="58" cy="69" r="2" fill="#064e3b"/><circle cx="70" cy="69" r="2" fill="#064e3b"/>` +
      `<path d="M40 77c12 10 36 10 48 0" stroke="#064e3b" stroke-width="3.5" stroke-linecap="round"/>` +
      `<path d="M48 80l5 7 5-5M70 82l5 5 5-7" fill="#fff" stroke="#064e3b" stroke-width="2" stroke-linejoin="round"/>` +
      `<path d="M48 102l16 7-16 7zM80 102l-16 7 16 7z" fill="#e11d48" stroke="#881337" stroke-width="2.2" stroke-linejoin="round"/><circle cx="64" cy="109" r="4.5" fill="#fb7185" stroke="#881337" stroke-width="2"/>`
  ),

  owl: wrap(
    `${rgrad("bg", "#1d4ed8", "#0b1120", "50%", "35%", "72%")}${grad("fe", "#b45309", "#78350f", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="24" cy="28" r="2" fill="#fef08a"/><circle cx="102" cy="24" r="2.2" fill="#fef08a"/><circle cx="108" cy="56" r="1.5" fill="#fff"/>`,
    `<path d="M36 44L26 24l24 12zM92 44l10-20-24 12z" fill="url(#fe)" stroke="#451a03" stroke-width="3" stroke-linejoin="round"/>` +
      `<ellipse cx="64" cy="76" rx="40" ry="38" fill="url(#fe)" stroke="#451a03" stroke-width="3.5"/>` +
      `<ellipse cx="64" cy="92" rx="24" ry="20" fill="#fef3c7"/>` +
      `<path d="M54 94c3 3 7 3 10 0M64 94c3 3 7 3 10 0M59 102c3 3 7 3 10 0" stroke="#b45309" stroke-width="2.2" stroke-linecap="round"/>` +
      `<circle cx="47" cy="65" r="16" fill="#fffbeb" stroke="#f59e0b" stroke-width="4"/>` +
      `<circle cx="81" cy="65" r="16" fill="#fffbeb" stroke="#f59e0b" stroke-width="4"/>` +
      `<path d="M63 65h2" stroke="#f59e0b" stroke-width="4"/>` +
      `<circle cx="47" cy="65" r="8" fill="#1e293b"/><circle cx="81" cy="65" r="8" fill="#1e293b"/>` +
      `<circle cx="44" cy="62" r="3" fill="#fff"/><circle cx="78" cy="62" r="3" fill="#fff"/>` +
      `<path d="M58 75h12l-6 10z" fill="#f59e0b" stroke="#92400e" stroke-width="2" stroke-linejoin="round"/>` +
      `<path d="M44 38l20-24 20 24z" fill="#312e81" stroke="#1e1b4b" stroke-width="2.8" stroke-linejoin="round"/>` +
      `<ellipse cx="64" cy="39" rx="25" ry="5" fill="#312e81" stroke="#1e1b4b" stroke-width="2.5"/>` +
      `<circle cx="64" cy="27" r="2.5" fill="#fde047"/>`
  ),

  octopus: wrap(
    `${rgrad("bg", "#0284c7", "#0c1e3d", "50%", "30%", "72%")}${grad("oc", "#f43f5e", "#9d174d", "30%", "0%", "70%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="24" cy="30" r="5" stroke="#bae6fd" stroke-width="2" opacity=".45"/><circle cx="102" cy="24" r="3.5" stroke="#bae6fd" stroke-width="2" opacity=".5"/><circle cx="108" cy="40" r="2" fill="#bae6fd" opacity=".5"/>`,
    `<path d="M22 96c-6 12 4 22 14 14 4-4 5-10 8-14M44 102c-2 14 10 18 16 10M84 102c2 14-10 18-16 10M106 96c6 12-4 22-14 14-4-4-5-10-8-14" stroke="url(#oc)" stroke-width="11" stroke-linecap="round"/>` +
      `<path d="M26 62c0-24 16-40 38-40s38 16 38 40c0 22-14 38-38 38S26 84 26 62z" fill="url(#oc)" stroke="#500724" stroke-width="3.5"/>` +
      `<ellipse cx="48" cy="37" rx="10" ry="5" transform="rotate(-24 48 37)" fill="#fda4af" opacity=".55"/>` +
      `<circle cx="48" cy="64" r="10" fill="#fff"/><circle cx="50" cy="64" r="5.5" fill="#0f172a"/><circle cx="52" cy="61" r="2" fill="#fff"/>` +
      `<path d="M36 47l60 22" stroke="#111827" stroke-width="4" stroke-linecap="round"/>` +
      `<circle cx="80" cy="64" r="11.5" fill="#111827" stroke="#facc15" stroke-width="2.5"/>` +
      `<path d="M52 82c7 6 19 6 24-1" stroke="#500724" stroke-width="3.5" stroke-linecap="round"/>`
  ),

  penguin: wrap(
    `${grad("bg", "#38bdf8", "#1e3a8a")}${grad("body", "#1e293b", "#090d16", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="22" cy="24" r="2.5" fill="#fff" opacity=".75"/><circle cx="104" cy="32" r="2" fill="#fff" opacity=".7"/><circle cx="94" cy="18" r="1.5" fill="#fff" opacity=".8"/><circle cx="32" cy="44" r="1.5" fill="#fff" opacity=".6"/>`,
    `<ellipse cx="64" cy="78" rx="42" ry="44" fill="url(#body)" stroke="#020617" stroke-width="3.5"/>` +
      `<path d="M64 56c-8-14-30-10-30 12 0 22 14 42 30 44 16-2 30-22 30-44 0-22-22-26-30-12z" fill="#f8fafc"/>` +
      `<circle cx="47" cy="66" r="6.5" fill="#0f172a"/><circle cx="81" cy="66" r="6.5" fill="#0f172a"/>` +
      `<circle cx="45" cy="63.5" r="2.3" fill="#fff"/><circle cx="79" cy="63.5" r="2.3" fill="#fff"/>` +
      `<ellipse cx="37" cy="76" rx="6" ry="3.5" fill="#fb7185" opacity=".7"/><ellipse cx="91" cy="76" rx="6" ry="3.5" fill="#fb7185" opacity=".7"/>` +
      `<path d="M53 74l11-5 11 5-11 11z" fill="#fb923c" stroke="#9a3412" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<path d="M47 94l17 8-17 8zM81 94l-17 8 17 8z" fill="#e11d48" stroke="#881337" stroke-width="2.2" stroke-linejoin="round"/><circle cx="64" cy="102" r="4.5" fill="#fda4af" stroke="#881337" stroke-width="2"/>`
  ),

  panda: wrap(
    `${grad("bg", "#6ee7b7", "#047857")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><rect x="14" y="0" width="8" height="128" fill="#065f46" opacity=".25"/><rect x="106" y="0" width="10" height="128" fill="#065f46" opacity=".22"/>`,
    `<circle cx="32" cy="37" r="15" fill="#18181b"/><circle cx="96" cy="37" r="15" fill="#18181b"/>` +
      `<ellipse cx="64" cy="72" rx="42" ry="38" fill="#fafafa" stroke="#18181b" stroke-width="3.5"/>` +
      `<ellipse cx="45" cy="68" rx="13" ry="15" transform="rotate(-14 45 68)" fill="#18181b"/>` +
      `<ellipse cx="83" cy="68" rx="13" ry="15" transform="rotate(14 83 68)" fill="#18181b"/>` +
      `<circle cx="46" cy="66" r="4.5" fill="#fff"/><circle cx="82" cy="66" r="4.5" fill="#fff"/>` +
      `<circle cx="47" cy="66" r="2.2" fill="#0f172a"/><circle cx="81" cy="66" r="2.2" fill="#0f172a"/>` +
      `<circle cx="45" cy="67" r="14" stroke="#facc15" stroke-width="3"/><circle cx="83" cy="67" r="14" stroke="#facc15" stroke-width="3"/><path d="M59 67h10" stroke="#facc15" stroke-width="3"/>` +
      `<ellipse cx="64" cy="80" rx="6" ry="4" fill="#18181b"/>` +
      `<path d="M54 88c5 5 15 5 20 0" stroke="#18181b" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M72 90l22-10" stroke="#15803d" stroke-width="3.5" stroke-linecap="round"/>` +
      `<path d="M90 81c6-10 18-8 18 1-8 6-14 5-18-1z" fill="#4ade80" stroke="#15803d" stroke-width="2"/>`
  ),

  ninja: wrap(
    `${rgrad("bg", "#b91c1c", "#18040a", "50%", "40%", "70%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="64" cy="54" r="44" fill="#fef3c7" opacity=".2"/>`,
    `<path d="M96 48c10-6 18-2 22 6-8 4-14 4-22 2z" fill="#ef4444" stroke="#450a0a" stroke-width="2.2" stroke-linejoin="round"/>` +
      `<circle cx="64" cy="70" r="40" fill="#18181b" stroke="#09090b" stroke-width="3.5"/>` +
      `<rect x="24" y="45" width="80" height="13" rx="6" fill="#dc2626" stroke="#450a0a" stroke-width="2.5"/>` +
      `<rect x="53" y="47" width="22" height="9" rx="3" fill="#cbd5e1" stroke="#475569" stroke-width="1.8"/>` +
      `<path d="M35 61h58c4 0 6 16-2 18H37c-8-2-6-18-2-18z" fill="#fed7aa" stroke="#09090b" stroke-width="2.5"/>` +
      `<path d="M41 66l15 4-13 5zM87 66l-15 4 13 5z" fill="#18181b"/>` +
      `<circle cx="48" cy="70" r="2.6" fill="#fbbf24"/><circle cx="80" cy="70" r="2.6" fill="#fbbf24"/>` +
      `<path d="M29 86c22 8 48 8 70 0M33 96c20 6 42 6 62 0" stroke="#27272a" stroke-width="3" stroke-linecap="round"/>`
  ),

  pirate: wrap(
    `${rgrad("bg", "#0e7490", "#081c24", "50%", "38%", "70%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/>`,
    `<path d="M16 48C26 20 50 16 64 26c14-10 38-6 48 22-16 8-80 8-96 0z" fill="#1e293b" stroke="#facc15" stroke-width="3" stroke-linejoin="round"/>` +
      `<circle cx="64" cy="34" r="5" fill="#facc15"/>` +
      `<path d="M32 68c0-18 14-26 32-26s32 8 32 26c0 12-6 20-12 24v12c0 5-4 8-9 8H53c-5 0-9-3-9-8V92c-6-4-12-12-12-24z" fill="#f8fafc" stroke="#1e293b" stroke-width="3.5" stroke-linejoin="round"/>` +
      `<circle cx="49" cy="69" r="9" fill="#0f172a"/><circle cx="47" cy="66" r="2.5" fill="#fff"/>` +
      `<path d="M33 54l62 18" stroke="#0f172a" stroke-width="4.5"/>` +
      `<circle cx="79" cy="69" r="11" fill="#0f172a" stroke="#facc15" stroke-width="2.5"/>` +
      `<path d="M61 81l3-5 3 5z" fill="#1e293b"/>` +
      `<rect x="47" y="91" width="34" height="12" rx="4" fill="#fff" stroke="#1e293b" stroke-width="2.5"/>` +
      `<rect x="65" y="92" width="8" height="10" fill="#facc15"/>` +
      `<path d="M56 91v12M65 91v12M73 91v12" stroke="#1e293b" stroke-width="2"/>`
  ),

  wizard: wrap(
    `${rgrad("bg", "#6d28d9", "#170b2b", "50%", "35%", "72%")}${grad("hat", "#312e81", "#1e1b4b", "30%", "0%", "70%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="22" cy="34" r="2" fill="#fde047"/><circle cx="106" cy="30" r="2.4" fill="#fde047"/><path d="M102 48l1.5 4 4 1.5-4 1.5-1.5 4-1.5-4-4-1.5 4-1.5z" fill="#fde047"/>`,
    `<path d="M34 92c2 20 18 28 30 30 12-2 28-10 30-30z" fill="#e2e8f0" stroke="#475569" stroke-width="2.8" stroke-linejoin="round"/>` +
      `<ellipse cx="64" cy="80" rx="31" ry="26" fill="#090714"/>` +
      `<ellipse cx="52" cy="78" rx="6" ry="7.5" fill="#facc15"/><ellipse cx="76" cy="78" rx="6" ry="7.5" fill="#facc15"/>` +
      `<circle cx="52" cy="77" r="2.5" fill="#fff"/><circle cx="76" cy="77" r="2.5" fill="#fff"/>` +
      `<path d="M40 94c8-6 16-4 24 0 8-4 16-6 24 0-6 10-16 14-24 10-8 4-18 0-24-10z" fill="#f8fafc" stroke="#94a3b8" stroke-width="2"/>` +
      `<path d="M32 62L58 12l24 14-8 14 22 22z" fill="url(#hat)" stroke="#0f0c29" stroke-width="3.2" stroke-linejoin="round"/>` +
      `<ellipse cx="64" cy="64" rx="48" ry="11" fill="url(#hat)" stroke="#0f0c29" stroke-width="3.2"/>` +
      `<path d="M38 56c16 4 36 4 52 0" stroke="#facc15" stroke-width="5" stroke-linecap="round"/>` +
      `<path d="M58 32l2 5 5 2-5 2-2 5-2-5-5-2 5-2z" fill="#fde047"/>`
  ),

  robot: wrap(
    `${grad("bg", "#0284c7", "#1e1b4b")}${grad("metal", "#e2e8f0", "#64748b", "20%", "0%", "80%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><path d="M0 32h128M0 64h128M0 96h128M32 0v128M64 0v128M96 0v128" stroke="#38bdf8" opacity=".12"/>`,
    `<path d="M64 36V18" stroke="#fb923c" stroke-width="5" stroke-linecap="round"/>` +
      `<circle cx="64" cy="16" r="7" fill="#facc15" stroke="#9a3412" stroke-width="2.5"/>` +
      `<rect x="16" y="60" width="12" height="24" rx="5" fill="#fb923c" stroke="#1e293b" stroke-width="2.5"/>` +
      `<rect x="100" y="60" width="12" height="24" rx="5" fill="#fb923c" stroke="#1e293b" stroke-width="2.5"/>` +
      `<rect x="24" y="34" width="80" height="72" rx="18" fill="url(#metal)" stroke="#1e293b" stroke-width="3.5"/>` +
      `<rect x="34" y="45" width="60" height="44" rx="10" fill="#091526" stroke="#334155" stroke-width="2.5"/>` +
      `<path d="M48 69l-7-7a4.5 4.5 0 0 1 7-5.5 4.5 4.5 0 0 1 7 5.5z" fill="#22d3ee"/>` +
      `<path d="M80 69l-7-7a4.5 4.5 0 0 1 7-5.5 4.5 4.5 0 0 1 7 5.5z" fill="#22d3ee"/>` +
      `<path d="M52 78c6 6 18 6 24 0" stroke="#38bdf8" stroke-width="3.5" stroke-linecap="round"/>` +
      `<rect x="48" y="94" width="32" height="6" rx="3" fill="#334155"/>`
  ),

  dragon: wrap(
    `${rgrad("bg", "#dc2626", "#2a0812", "50%", "38%", "70%")}${grad("dr", "#10b981", "#065f46", "40%", "0%", "60%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="22" cy="30" r="2.5" fill="#fde047" opacity=".75"/><circle cx="106" cy="40" r="2" fill="#fb923c" opacity=".8"/>`,
    `<path d="M38 42C24 28 24 14 38 14c-4 10 2 18 12 22zM90 42c14-14 14-28 0-28 4 10-2 18-12 22z" fill="#facc15" stroke="#78350f" stroke-width="2.8" stroke-linejoin="round"/>` +
      `<path d="M24 58L14 48l16-4zM104 58l10-10-16-4z" fill="#facc15" stroke="#064e3b" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<path d="M26 70c0-24 16-38 38-38s38 14 38 38c0 22-16 36-38 36S26 92 26 70z" fill="url(#dr)" stroke="#052e16" stroke-width="3.5"/>` +
      `<ellipse cx="64" cy="86" rx="28" ry="18" fill="#a7f3d0"/>` +
      `<path d="M40 58l16 6-14 8zM88 58l-16 6 14 8z" fill="#facc15" stroke="#052e16" stroke-width="2.5" stroke-linejoin="round"/>` +
      `<ellipse cx="47" cy="65" rx="2.3" ry="5" fill="#052e16"/><ellipse cx="81" cy="65" rx="2.3" ry="5" fill="#052e16"/>` +
      `<circle cx="55" cy="80" r="2.5" fill="#052e16"/><circle cx="73" cy="80" r="2.5" fill="#052e16"/>` +
      `<circle cx="41" cy="81" r="4.5" fill="#fff" opacity=".7"/><circle cx="34" cy="77" r="3" fill="#fff" opacity=".5"/>` +
      `<circle cx="87" cy="81" r="4.5" fill="#fff" opacity=".7"/><circle cx="94" cy="77" r="3" fill="#fff" opacity=".5"/>` +
      `<path d="M48 92c8 7 24 7 32 0" stroke="#052e16" stroke-width="3" stroke-linecap="round"/>` +
      `<path d="M52 93l4 6 4-5M68 94l4 5 4-6" fill="#fff" stroke="#052e16" stroke-width="1.8" stroke-linejoin="round"/>`
  ),

  boba: wrap(
    `${grad("bg", "#fda4af", "#fbbf24")}${grad("tea", "#fde68a", "#c08457", "50%", "0%", "50%", "100%")}`,
    `<rect width="128" height="128" fill="url(#bg)"/><circle cx="24" cy="28" r="10" fill="#fff" opacity=".18"/><circle cx="104" cy="96" r="14" fill="#fff" opacity=".14"/>`,
    `<path d="M74 44l10-30 11 4-10 30z" fill="#14b8a6" stroke="#134e4a" stroke-width="3" stroke-linejoin="round"/>` +
      `<path d="M32 42h64l-8 66c-1 6-6 10-12 10H52c-6 0-11-4-12-10z" fill="url(#tea)" stroke="#5c3317" stroke-width="3.5" stroke-linejoin="round"/>` +
      `<path d="M30 42c0-7 15-10 34-10s34 3 34 10H30z" fill="#fffbeb" stroke="#5c3317" stroke-width="3.5" stroke-linejoin="round"/>` +
      `<circle cx="48" cy="104" r="6" fill="#29150b"/><circle cx="62" cy="108" r="6" fill="#29150b"/><circle cx="77" cy="104" r="6" fill="#29150b"/><circle cx="55" cy="94" r="5.5" fill="#29150b"/><circle cx="71" cy="94" r="5.5" fill="#29150b"/>` +
      `<circle cx="49" cy="67" r="6" fill="#29150b"/><circle cx="79" cy="67" r="6" fill="#29150b"/>` +
      `<circle cx="47" cy="65" r="2.2" fill="#fff"/><circle cx="77" cy="65" r="2.2" fill="#fff"/>` +
      `<ellipse cx="40" cy="76" rx="6" ry="3.5" fill="#fb7185" opacity=".7"/><ellipse cx="88" cy="76" rx="6" ry="3.5" fill="#fb7185" opacity=".7"/>` +
      `<path d="M55 75c3 4 6 4 9 0 3 4 6 4 9 0" stroke="#5c3317" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`
  )
};
