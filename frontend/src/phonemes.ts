// Kokoro v1 has its own alphabet. In particular, capitals and lowercase letters
// are different tokens. Examples are raw phones so they work without eSpeak.
// See studio/phonetics.py and https://github.com/hexgrad/misaki/blob/main/EN_PHONES.md
type Entry = [symbol: string, example: string, phones: string, hint: string]
const groups = {
  Vowels: [
    ['ə', '[a]bout', 'əbˈWt', 'Schwa, a relaxed unstressed “uh”'],
    ['ɪ', 's[i]t', 'sˈɪt', 'Short i'],
    ['i', 's[ee]', 'sˈi', 'Long ee'],
    ['ɛ', 'b[e]d', 'bˈɛd', 'Short e, “eh”'],
    ['æ', 'c[a]t', 'kˈæt', 'American short a'],
    ['ʌ', 'c[u]p', 'kˈʌp', 'Stressed “uh”'],
    ['ɑ', 'sp[a]', 'spˈɑ', 'Open “ah”'],
    ['ɔ', 'l[aw]', 'lˈɔ', 'Rounded “aw”'],
    ['ʊ', 'b[oo]k', 'bˈʊk', 'Short oo'],
    ['u', 'm[oo]n', 'mˈun', 'Long oo'],
    ['ɜ', 'b[ir]d', 'bˈɜɹd', 'Stressed vowel before r in American English'],
    ['ɚ', 'teach[er]', 'tˈiʧɚ', 'Unstressed American er'],
    ['A', 'd[ay]', 'dˈA', 'Glide from e to ɪ, “ay”'],
    ['I', 'm[y]', 'mˈI', 'Glide from a to ɪ, “eye”'],
    ['O', 'g[o]', 'ɡˈO', 'American oh, oʊ'],
    ['Q', 'n[o]', 'nˈQ', 'British oh, əʊ'],
    ['W', 'h[ow]', 'hˈW', 'Glide from a to ʊ, “ow”'],
    ['Y', 't[oy]', 'tˈY', 'Glide from ɔ to ɪ, “oy”'],
    ['ɒ', 'l[o]t', 'lˈɒt', 'British short o'],
    ['a', 'm[a]p', 'mˈap', 'Open a, also used in British English'],
    ['ᵊ', 'litt[l]e', 'lˈɪTᵊl', 'Very light schwa before a consonant'],
    ['ᵻ', 'box[e]s', 'bˈɑksᵻz', 'Weak vowel between ə and ɪ'],
  ],
  Consonants: [
    ['ʃ', '[sh]ip', 'ʃˈɪp', 'Quiet sh'],
    ['ʒ', 'vi[s]ion', 'vˈɪʒən', 'Voiced sh, “zh”'],
    ['ʧ', '[ch]ip', 'ʧˈɪp', 'Ch, a single tʃ sound'],
    ['ʤ', '[j]am', 'ʤˈæm', 'J, a single dʒ sound'],
    ['θ', '[th]in', 'θˈɪn', 'Unvoiced th, air between your teeth'],
    ['ð', '[th]en', 'ðˈɛn', 'Voiced th, with a buzz'],
    ['ŋ', 'si[ng]', 'sˈɪŋ', 'Nasal ng without a hard g'],
    ['ɹ', '[r]ed', 'ɹˈɛd', 'English r'],
    ['ɡ', '[g]o', 'ɡˈO', 'Hard g, use this symbol for the sound in “get”'],
    ['j', '[y]es', 'jˈɛs', 'English y sound'],
    ['T', 'ci[t]y', 'sˈɪTi', 'Quick American t or d tap'],
    ['b', '[b]at', 'bˈæt', 'Voiced lip pop'],
    ['p', '[p]en', 'pˈɛn', 'Unvoiced lip pop'],
    ['d', '[d]og', 'dˈɔɡ', 'Voiced d'],
    ['t', '[t]ea', 'tˈi', 'Unvoiced t'],
    ['k', '[k]ey', 'kˈi', 'Hard k or c'],
    ['f', '[f]an', 'fˈæn', 'Unvoiced f'],
    ['v', '[v]an', 'vˈæn', 'Voiced v'],
    ['s', '[s]un', 'sˈʌn', 'Hissing s'],
    ['z', '[z]oo', 'zˈu', 'Buzzing z'],
    ['h', '[h]at', 'hˈæt', 'Breathy h'],
    ['l', '[l]ip', 'lˈɪp', 'English l'],
    ['m', '[m]ap', 'mˈæp', 'Nasal m, lips together'],
    ['n', '[n]et', 'nˈɛt', 'Nasal n, tongue behind the teeth'],
    ['w', '[w]et', 'wˈɛt', 'Rounded w'],
  ],
  Marks: [
    ['ˈ', 'Stress', 'pɚmˈɪt', 'Put before the strongest sound, as in per-MIT'],
    ['ˌ', 'Lighter', 'ˌOvɚkˈʌm', 'Secondary stress, as on “o” in overcome'],
    ['ː', 'Long', 'sˈiː', 'Put after a sound to hold it longer, as in “see”'],
    ['̃', 'Nasal', 'bɔ̃', 'Put after a vowel for nasal resonance, as in French bon'],
    ['ʰ', 'Puff', 'kʰa', 'Add a puff of air after a consonant'],
    ['ʲ', 'Y glide', 'kʲa', 'Add a y-like glide after a consonant'],
    ['ᵝ', 'Lips', 'sɯᵝ', 'Compress the lips, as on a Japanese u'],
    ['→', 'Level', 'ma→', 'Mandarin first tone, high and level'],
    ['↗', 'Rising', 'ma↗', 'Mandarin second tone, rising'],
    ['↓', 'Low', 'ma↓', 'Mandarin third tone, low or dipping'],
    ['↘', 'Falling', 'ma↘', 'Mandarin fourth tone, falling'],
    [' ', 'Space', '', 'Separate words'],
    [',', 'Comma', '', 'Separate phrases'],
    ['.', 'Period', '', 'End a statement'],
    ['?', 'Question', '', 'End a question'],
    ['!', 'Emphasis', '', 'End an exclamation'],
    ['…', 'Ellipsis', '', 'Trail off'],
    ['—', 'Dash', '', 'Break a phrase'],
    [':', 'Colon', '', 'Introduce a phrase'],
    [';', 'Semicolon', '', 'Separate clauses'],
    ['(', 'Open', '', 'Begin a parenthesis'],
    [')', 'Close', '', 'End a parenthesis'],
    ['"', 'Quote', '', 'Mark quoted speech'],
    ['“', 'Open', '', 'Begin a quotation'],
    ['”', 'Close', '', 'End a quotation'],
  ],
  'More sounds': [
    ['e', 'caf[é]', 'kafˈe', 'Steady e, as in French'],
    ['o', 's[o]l', 'sˈol', 'Steady o, as in Spanish'],
    ['y', 'l[u]ne', 'lˈyn', 'French u, say ee with rounded lips'],
    ['ø', 'd[eu]x', 'dˈø', 'French closed eu, rounded lips'],
    ['œ', 's[œu]r', 'sˈœʁ', 'French open eu, rounded lips'],
    ['ɐ', 'cas[a]', 'kˈazɐ', 'Nearly open central vowel, as in Portuguese'],
    ['ɨ', 't[ɨ]', 'tɨ', 'High central vowel with relaxed lips'],
    ['ɯ', 's[u]', 'sɯᵝ', 'High back vowel with unrounded lips'],
    ['ɤ', 'g[e]', 'kɤ↘', 'Unrounded back vowel, as in Mandarin gè'],
    ['ɥ', 'h[ui]t', 'ɥit', 'French rounded y glide'],
    ['ɰ', 'ɰa', 'ɰa', 'W-like glide with unrounded lips'],
    ['ɾ', 'pe[r]o', 'pˈeɾo', 'Single tongue tap, as in Spanish'],
    ['r', 'pe[rr]o', 'pˈero', 'Rolled r, as in Spanish'],
    ['ʁ', '[r]ue', 'ʁˈy', 'French r from the back of the mouth'],
    ['ɲ', 'ni[ñ]o', 'nˈiɲo', 'Spanish ñ, like ny'],
    ['ʎ', 'fi[lh]o', 'fˈiʎu', 'Portuguese lh, a palatal l'],
    ['β', 'u[v]a', 'ˈuβa', 'Soft Spanish b or v with both lips'],
    ['ɣ', 'la[g]o', 'lˈaɣo', 'Soft Spanish g with airflow'],
    ['ʝ', '[y]o', 'ʝˈo', 'Frictional y, as in Spanish'],
    ['x', '[j]ota', 'xˈota', 'Raspy h, as in Spanish'],
    ['χ', 'aχ', 'aχ', 'Raspy sound far back in the throat'],
    ['ç', 'i[ch]', 'iç', 'Soft hiss, as in German ich'],
    ['ɸ', '[f]u', 'ɸɯᵝ', 'Japanese f, air between the lips'],
    ['ʋ', 'ʋa', 'ʋa', 'Light contact of lower lip and teeth, between v and w'],
    ['ʔ', 'uh[-]oh', 'ˈʌʔO', 'Glottal stop, catch in the throat'],
    ['S', 'pa[ss]o', 'pˈaSo', 'Double s, as in Italian'],
    ['ʣ', 'ʣa', 'ʣa', 'Joined dz sound'],
    ['ʦ', '[ts]u', 'ʦɯᵝ', 'Joined ts sound'],
    ['ʨ', '[ch]i', 'ʨi', 'Japanese ch with tongue raised'],
    ['ʥ', '[j]i', 'ʥi', 'Japanese j with tongue raised'],
    ['ɕ', '[sh]i', 'ɕi', 'Japanese sh with tongue raised'],
    ['ɴ', 'ho[n]', 'hoɴ', 'Japanese final nasal'],
    ['ꭧ', '[zh]a', 'ꭧa→', 'Mandarin zh with tongue curled back'],
    ['ʂ', '[sh]a', 'ʂa→', 'Mandarin sh with tongue curled back'],
    ['ɻ', '[r]e', 'ɻɤ↘', 'Mandarin r with tongue curled back'],
    ['ʈ', 'ʈa', 'ʈa', 'Retroflex t, curl the tongue tip back'],
    ['ɖ', 'ɖa', 'ɖa', 'Retroflex d, curl the tongue tip back'],
    ['ɳ', 'ɳa', 'ɳa', 'Retroflex n, curl the tongue tip back'],
    ['ɽ', 'aɽa', 'aɽa', 'Tap with the tongue tip curled back'],
    ['c', 'ca', 'ca', 'K-like stop with the tongue against the hard palate'],
    ['ɟ', 'ɟa', 'ɟa', 'G-like stop with the tongue against the hard palate'],
    ['q', 'qa', 'qa', 'K-like stop far back in the mouth'],
  ],
} satisfies Record<string, Entry[]>

export const categories = Object.keys(groups)
export const sounds = Object.entries(groups).flatMap(([category, entries]) =>
  entries.map(([symbol, example, phones, hint]) => ({
    symbol,
    glyph: symbol === ' ' ? '␣' : symbol === '̃' ? '◌̃' : symbol,
    category,
    example: example.replace(/[[\]]/g, ''),
    parts: example.split(/[[\]]/),
    phones,
    hint,
  })),
)
export type Sound = (typeof sounds)[number]
export const bySymbol = new Map(sounds.map((s) => [s.symbol, s]))

export function findSounds(category: string, query: string) {
  const search = query.trim()
  if (!search) return sounds.filter((s) => s.category === category)
  const lower = search.toLowerCase()
  const rank = (s: Sound) => {
    if (s.symbol === search) return 0
    if (s.parts[1] === lower || s.example.toLowerCase() === lower) return 1
    if (s.example.toLowerCase().includes(lower)) return 2
    if (s.hint.toLowerCase().includes(lower)) return 3
    return 4
  }
  return sounds.filter((s) => rank(s) < 4).sort((a, b) => rank(a) - rank(b))
}
