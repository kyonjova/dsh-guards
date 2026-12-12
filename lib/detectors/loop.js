/**
 * Pure per-channel streaming loop detectors implementing the 10-signature
 * catalog and false-positive gates from the guard design.
 *
 * Each channel ('text', 'reasoning', 'tool-input') uses an independent detector
 * instance so clean reasoning never pollutes output-text detection and vice versa.
 */

export const LOOP_SIGNATURES = Object.freeze({
  VERBATIM_TAIL_REPEAT: 'verbatim-tail-repeat',
  NEAR_DUPLICATE_SEGMENTS: 'near-duplicate-segments',
  LOW_DIVERSITY_TAIL: 'low-diversity-tail',
  REPLACEMENT_GLYPH_BURST: 'replacement-glyph-burst',
  WHITESPACE_COLLAPSE_REPEAT: 'whitespace-collapse-repeat',
  PROGRESS_LEXICON_STALL: 'progress-lexicon-stall',
  SHORT_FRAME_INTENT_RECYCLE: 'short-frame-intent-recycle',
  MICRO_FRAME_RECYCLE: 'micro-frame-recycle',
  INTENT_FRAME_THRASH: 'intent-frame-thrash',
  TOOL_INPUT_LOOP: 'tool-input-loop',
})

const LETTER_OR_EMOJI_RE = /[\p{L}\p{Extended_Pictographic}]/u
const LETTER_RE = /\p{L}/u
const DIGIT_RE = /\d/
const WORD_RE = /[\p{L}\p{N}_'-]+/gu

// Concrete anchors indicating real technical progression rather than filler narration.
const CONCRETE_ANCHOR_PATTERNS = [
  /`[^`\n]{2,}`/,                                     // inline backtick code span
  /(?:^|[\s([{"'])(?:\.{0,2}\/|~\/)?[\w.-]+\/[\w./-]+/, // file or directory path
  /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/,                    // snake_case identifier
  /\b[a-z]+[A-Z][a-zA-Z0-9]*\b/,                      // camelCase identifier
  /\b[a-z][a-z0-9]{1,}-[a-z0-9][a-z0-9-]*\b/,         // kebab-case identifier (branch, pkg, skill)
  /\b[A-Z]{2,}_[A-Z0-9_]+\b/,                         // CONSTANT_NAME
  /(?:^|\s)--[a-z][a-z0-9-]+/,                        // CLI long flag
  /(?::\d+(?::\d+)?\b|#\d+\b|0x[0-9a-fA-F]+\b|\b\d+-\d+\b)/, // line number, range, issue #, hex literal
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b/, // git commit SHA
  /\b\w+\.(?:ts|js|mjs|cjs|py|rs|go|c|cc|cpp|h|hpp|md|json|ya?ml|toml|sh|cu|cuh)\b/i,
]

const INTENT_PREFIX_RE =
  /^(?:(?:wait|ok|okay|alright|actually|now|next|first|then|so|hmm|well)[,.\s]+)?(let me|let's|i(?:'ll| will| should| need to| want to| am going to| can| must))\s+([a-z]+)/i

const INTENT_SPLIT_RE =
  /(?=(?:^|[.!?\n]\s*|\s+)(?:(?:wait|ok|okay|now|next|actually)[,\s]+)?(?:let me|let's|i'll|i will|i should|i need to)\s+[a-z]+)/gi

const STOPWORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'is', 'it', 'that',
  'this', 'with', 'as', 'at', 'by', 'from', 'be', 'are', 'was', 'were', 'so', 'now',
  'then', 'just', 'here', 'there', 'we', 'i', 'me', 'my', 'our', 'can', 'will', 'should',
  'let', 'need', 'also', 'still', 'more', 'very', 'really', 'about', 'into', 'out', 'up',
  'if', 'when', 'while', 'than', 'but', 'not', 'no', 'yes', 'all', 'any', 'each', 'some',
  'i\'ll', 'let\'s', 'don\'t', 'doesn\'t', 'isn\'t', 'check', 'verify', 'look', 'see',
  'get', 'do', 'make', 'use', 'go', 'wait', 'ok', 'okay', 'actually', 'first', 'next',
])

/**
 * Advance markdown code-fence state (`{ marker, len } | null`) across `text`.
 * @param {string} text
 * @param {{ marker: string, len: number } | null} [initialFence]
 * @returns {{ marker: string, len: number } | null}
 */
function advanceFenceState(text, initialFence = null) {
  let inFence = initialFence
  const lines = text.split('\n')
  for (const line of lines) {
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      const len = fenceMatch[1].length
      if (!inFence) {
        inFence = { marker, len }
      } else if (inFence.marker === marker && len >= inFence.len && trimmed.slice(len).trim() === '') {
        inFence = null
      }
    }
  }
  return inFence
}

/**
 * Determine whether the tail of `text` is currently inside an unclosed
 * fenced code block (``` or ~~~) or ends with a blockquote block (`> ...`).
 * @param {string} text
 * @param {{ marker: string, len: number } | null} [initialFence]
 * @returns {boolean}
 */
export function isTailQuotedOrFenced(text, initialFence = null) {
  if (advanceFenceState(text, initialFence)) return true

  // Check if the last 4 non-empty lines are markdown blockquotes.
  const lines = text.split('\n')
  let nonEmpty = 0
  let quoted = 0
  for (let i = lines.length - 1; i >= 0 && nonEmpty < 4; i--) {
    const t = lines[i].trimStart()
    if (!t) continue
    nonEmpty++
    if (t.startsWith('>')) quoted++
  }
  return nonEmpty >= 2 && quoted === nonEmpty
}

/**
 * Strip fenced code blocks and blockquote lines while preserving exact offsets
 * by replacing removed characters with spaces/newlines.
 * @param {string} text
 * @param {{ marker: string, len: number } | null} [initialFence]
 * @returns {string}
 */
export function maskFencesAndQuotes(text, initialFence = null) {
  const lines = text.split('\n')
  let inFence = initialFence
  const out = new Array(lines.length)
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const trimmed = line.trimStart()
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1][0]
      const len = fenceMatch[1].length
      if (!inFence) {
        inFence = { marker, len }
      } else if (inFence.marker === marker && len >= inFence.len && trimmed.slice(len).trim() === '') {
        inFence = null
      }
      out[i] = ' '.repeat(line.length)
      continue
    }
    if (inFence || trimmed.startsWith('>')) {
      out[i] = ' '.repeat(line.length)
    } else {
      out[i] = line
    }
  }
  return out.join('\n')
}

/**
 * Extract concrete technical anchors from a segment.
 * @param {string} text
 * @returns {Set<string>}
 */
export function extractConcreteAnchors(text) {
  const anchors = new Set()
  for (const baseRe of CONCRETE_ANCHOR_PATTERNS) {
    const re = new RegExp(baseRe.source, baseRe.flags.includes('g') ? baseRe.flags : baseRe.flags + 'g')
    let match
    while ((match = re.exec(text)) !== null) {
      const token = match[0].trim()
      if (token.length >= 2) anchors.add(token)
    }
  }
  return anchors
}

function normalizeSegment(s) {
  return s.toLowerCase().replace(/\s+/g, ' ').trim()
}

function charTrigrams(s) {
  const set = new Set()
  if (s.length < 3) return set
  for (let i = 0; i <= s.length - 3; i++) {
    set.add(s.slice(i, i + 3))
  }
  return set
}

function jaccard(a, b) {
  if (a.size === 0 && b.size === 0) return 1
  if (a.size === 0 || b.size === 0) return 0
  let inter = 0
  const [small, large] = a.size <= b.size ? [a, b] : [b, a]
  for (const item of small) {
    if (large.has(item)) inter++
  }
  const union = a.size + b.size - inter
  return union === 0 ? 0 : inter / union
}

/**
 * Detect Unicode replacement-glyph burst (`\uFFFD`) in the tail.
 */
function detectReplacementGlyphBurst(text, baseOffset) {
  if (text.length < 100) return null
  const tailStart = text.length - 100
  const tail = text.slice(tailStart)
  let count = 0
  let firstRel = -1
  for (let i = 0; i < tail.length; i++) {
    if (tail.charCodeAt(i) === 0xFFFD) {
      count++
      if (firstRel === -1) firstRel = i
    }
  }
  if (count >= 10) {
    return {
      signature: LOOP_SIGNATURES.REPLACEMENT_GLYPH_BURST,
      trimAt: baseOffset + tailStart + firstRel,
      detail: `${count} replacement glyphs in last 100 chars`,
      repeatedUnit: '\uFFFD',
    }
  }
  return null
}

/**
 * Detect low character diversity in a saturated 250-char single-line tail.
 * False-positive gates:
 * - saturated window (>= 250 raw chars)
 * - > 90% whitespace dominance -> formatting/padding, suppress
 * - interior newline after trailing whitespace trim -> ASCII map/table, suppress
 */
function detectLowDiversityTail(text, baseOffset, isProseChannel) {
  if (text.length < 250) return null
  if (isProseChannel && isTailQuotedOrFenced(text)) return null

  const rawTailStart = text.length - 250
  const rawTail = text.slice(rawTailStart)

  let wsCount = 0
  for (let i = 0; i < rawTail.length; i++) {
    if (/\s/.test(rawTail[i])) wsCount++
  }
  if (wsCount / rawTail.length > 0.9) return null

  const trimmed = rawTail.replace(/\s+$/, '')
  if (trimmed.length < 180) return null
  if (trimmed.includes('\n')) return null

  const distinct = new Set()
  for (const ch of trimmed) {
    distinct.add(ch)
    if (distinct.size > 10) return null
  }

  // Walk backward in `text` to locate start of low-diversity run.
  let runStart = rawTailStart
  while (runStart > 0 && distinct.has(text[runStart - 1])) {
    runStart--
  }

  return {
    signature: LOOP_SIGNATURES.LOW_DIVERSITY_TAIL,
    trimAt: baseOffset + runStart,
    detail: `${distinct.size} distinct chars across ${trimmed.length}-char tail`,
    repeatedUnit: trimmed.slice(0, Math.min(20, trimmed.length)),
  }
}

/**
 * Detect verbatim back-to-back unit repeat at the tail.
 * Thresholds: unit length 2..60, >= 4 copies, >= 180 repeated chars, contains letter or emoji.
 */
function detectVerbatimTailRepeat(text, baseOffset, isProseChannel, signatureOverride = null) {
  if (text.length < 180) return null
  if (isProseChannel && isTailQuotedOrFenced(text)) return null

  const trimmedEnd = text.replace(/[ \t]+$/, '').length
  const candidateEnds = trimmedEnd === text.length ? [text.length] : [text.length, trimmedEnd]

  for (const end of candidateEnds) {
    if (end < 180) continue
    const lastCh = text.charCodeAt(end - 1)
    for (let unitLen = 2; unitLen <= 60; unitLen++) {
      if (unitLen * 4 > end) break
      // O(1) integer pre-filter rejects >99% of periods without allocating slices or running regex.
      if (
        text.charCodeAt(end - 1 - unitLen) !== lastCh ||
        text.charCodeAt(end - 1 - unitLen * 2) !== lastCh ||
        text.charCodeAt(end - unitLen) !== text.charCodeAt(end - unitLen * 2)
      ) {
        continue
      }
      const unit = text.slice(end - unitLen, end)
      if (!LETTER_OR_EMOJI_RE.test(unit)) continue
      if (unit.trim().length < 2) continue

      let copies = 1
      let pos = end - unitLen
      while (pos >= unitLen && text.slice(pos - unitLen, pos) === unit) {
        copies++
        pos -= unitLen
      }
      const repeatedChars = copies * unitLen
      if (copies >= 4 && repeatedChars >= 180) {
        return {
          signature: signatureOverride ?? LOOP_SIGNATURES.VERBATIM_TAIL_REPEAT,
          trimAt: baseOffset + pos,
          detail: `${copies} copies of ${unitLen}-char unit (${repeatedChars} chars)`,
          repeatedUnit: unit,
        }
      }
    }
  }
  return null
}

/**
 * Detect repeated units separated by varying whitespace/newlines.
 */
function detectWhitespaceCollapseRepeat(text, baseOffset, isProseChannel, signatureOverride = null) {
  if (text.length < 180) return null
  if (isProseChannel && isTailQuotedOrFenced(text)) return null

  const winStart = Math.max(0, text.length - 1600)
  const slice = text.slice(winStart)

  // Build collapsed string + map each collapsed index back to its raw offset.
  let collapsed = ''
  const offsetMap = []
  let inWs = false
  for (let i = 0; i < slice.length; i++) {
    const ch = slice[i]
    if (/\s/.test(ch)) {
      if (!inWs && collapsed.length > 0) {
        collapsed += ' '
        offsetMap.push(winStart + i)
      }
      inWs = true
    } else {
      collapsed += ch
      offsetMap.push(winStart + i)
      inWs = false
    }
  }
  // Trim single trailing space if present.
  if (collapsed.endsWith(' ')) {
    collapsed = collapsed.slice(0, -1)
    offsetMap.pop()
  }
  if (collapsed.length < 180) return null

  const cEnd = collapsed.length
  const cLast = collapsed.charCodeAt(cEnd - 1)
  for (let unitLen = 2; unitLen <= 60; unitLen++) {
    if (unitLen * 4 > cEnd) break
    if (
      collapsed.charCodeAt(cEnd - 1 - unitLen) !== cLast ||
      collapsed.charCodeAt(cEnd - 1 - unitLen * 2) !== cLast ||
      collapsed.charCodeAt(cEnd - unitLen) !== collapsed.charCodeAt(cEnd - unitLen * 2)
    ) {
      continue
    }
    const unit = collapsed.slice(cEnd - unitLen)
    if (!LETTER_OR_EMOJI_RE.test(unit)) continue
    if (unit.trim().length < 2) continue

    let copies = 1
    let pos = cEnd - unitLen
    while (pos >= unitLen && collapsed.slice(pos - unitLen, pos) === unit) {
      copies++
      pos -= unitLen
    }
    const repeatedChars = copies * unitLen
    if (copies >= 4 && repeatedChars >= 180) {
      const rawStart = offsetMap[pos] ?? winStart
      return {
        signature: signatureOverride ?? LOOP_SIGNATURES.WHITESPACE_COLLAPSE_REPEAT,
        trimAt: baseOffset + rawStart,
        detail: `${copies} whitespace-collapsed copies of ${unitLen}-char unit`,
        repeatedUnit: unit.trim(),
      }
    }
  }
  return null
}

/**
 * Split text into segments with exact raw start offsets, capping each segment at 700 chars.
 * @param {string} text
 * @returns {{ raw: string, norm: string, start: number, end: number }[]}
 */
function splitSegments(text) {
  const segments = []
  // Split on newline boundaries (paragraphs/lines); further split long lines at sentence boundaries or 700 chars.
  const re = /[^\n]+/g
  let m
  while ((m = re.exec(text)) !== null) {
    const rawLine = m[0]
    const lineStart = m.index
    if (rawLine.trim().length === 0) continue

    if (rawLine.length <= 700) {
      const norm = normalizeSegment(rawLine)
      if (norm.length > 0) {
        segments.push({ raw: rawLine, norm, start: lineStart, end: lineStart + rawLine.length })
      }
    } else {
      // Split long lines at sentence punctuation or 700-char caps.
      let cursor = 0
      while (cursor < rawLine.length) {
        let end = Math.min(cursor + 700, rawLine.length)
        if (end < rawLine.length) {
          const chunk = rawLine.slice(cursor, end)
          const lastPunct = Math.max(chunk.lastIndexOf('. '), chunk.lastIndexOf('! '), chunk.lastIndexOf('? '))
          if (lastPunct >= 120) end = cursor + lastPunct + 1
        }
        const piece = rawLine.slice(cursor, end)
        const norm = normalizeSegment(piece)
        if (norm.length > 0) {
          segments.push({ raw: piece, norm, start: lineStart + cursor, end: lineStart + end })
        }
        cursor = end
      }
    }
  }
  return segments
}

const STRUCTURED_LIST_LINE_RE = /^\s*(?:[-*+•]\s+|\d+[.)]\s+|[a-zA-Z][.)]\s+|\[[ xX]\]\s+|[✔✖✓✗]\s+|\|)/

/**
 * Near-duplicate segments:
 * Segment cap 700 chars, normalized len >= 60, trigram Jaccard >= 0.8,
 * >= 4 matches in a 16-segment window counted over the newest 8, warm-up >= 8 segments.
 * False-positive gates:
 * - Tail-monotone: the newest segment itself must match a prior segment.
 * - Templated structured lists (numbered/bulleted changelogs, test outputs) and
 *   segments introducing distinct concrete anchors are exempt.
 */
function detectNearDuplicateSegments(segments, baseOffset, signatureOverride = null, isProseChannel = true) {
  const eligible = segments.filter((s) => s.norm.length >= 60)
  if (eligible.length < 8) return null

  const win = eligible.slice(-16)
  const newestStart = Math.max(0, win.length - 8)
  const newest = win.slice(newestStart)

  if (isProseChannel) {
    // Exempt structured numbered/bulleted lists, changelogs, and test output listings.
    const listCount = newest.filter((s) => STRUCTURED_LIST_LINE_RE.test(s.raw)).length
    if (listCount >= Math.ceil(newest.length / 2)) return null
  }

  const trigrams = win.map((s) => charTrigrams(s.norm))

  // Tail-monotone check: the latest segment itself must be near-duplicate of a prior segment.
  const lastIdx = win.length - 1
  let tailMatched = false
  for (let j = 0; j < lastIdx; j++) {
    if (jaccard(trigrams[lastIdx], trigrams[j]) >= 0.8) {
      tailMatched = true
      break
    }
  }
  if (!tailMatched) return null

  const priorAnchors = new Set()
  if (isProseChannel) {
    for (let i = 0; i < newestStart; i++) {
      for (const a of extractConcreteAnchors(win[i].raw)) priorAnchors.add(a)
    }
  }

  let matches = 0
  let anchorFreeMatches = 0
  let firstMatchOffset = -1
  let sampleUnit = ''

  for (let i = newestStart; i < win.length; i++) {
    let matched = false
    for (let j = 0; j < i; j++) {
      if (jaccard(trigrams[i], trigrams[j]) >= 0.8) {
        matched = true
        break
      }
    }
    if (matched) {
      matches++
      if (isProseChannel) {
        let introducedNewAnchor = false
        for (const a of extractConcreteAnchors(win[i].raw)) {
          if (!priorAnchors.has(a)) {
            priorAnchors.add(a)
            introducedNewAnchor = true
          }
        }
        if (!introducedNewAnchor) anchorFreeMatches++
      } else {
        anchorFreeMatches++
      }
      if (firstMatchOffset === -1) {
        firstMatchOffset = win[i].start
        sampleUnit = win[i].norm.slice(0, 60)
      }
    }
  }

  if (matches >= 4 && anchorFreeMatches >= 3) {
    return {
      signature: signatureOverride ?? LOOP_SIGNATURES.NEAR_DUPLICATE_SEGMENTS,
      trimAt: baseOffset + firstMatchOffset,
      detail: `${matches}/8 recent segments near-duplicate (Jaccard >= 0.8)`,
      repeatedUnit: sampleUnit,
    }
  }
  return null
}

/**
 * Progress-lexicon stall:
 * Last >= 8 contiguous prose segments introduce no new concrete anchors and exhibit
 * low lexical novelty across the window. Exempts structured list/test listings.
 */
function detectProgressLexiconStall(segments, baseOffset) {
  // Wait for 8 complete segments (ignore an incomplete trailing segment still streaming in).
  const complete = segments.length > 0 ? segments.slice(0, -1) : []
  if (complete.length < 8) return null
  const prior = complete.slice(0, -8)
  const recent = complete.slice(-8)

  if (recent.some((s) => s.norm.length < 15)) return null
  if (recent.filter((s) => STRUCTURED_LIST_LINE_RE.test(s.raw)).length >= 4) return null

  const seenAnchors = new Set()
  for (const s of prior) {
    for (const a of extractConcreteAnchors(s.raw)) seenAnchors.add(a)
  }

  // If any recent segment introduces a genuinely new concrete anchor, disarm.
  for (const s of recent) {
    const anchors = extractConcreteAnchors(s.raw)
    for (const a of anchors) {
      if (!seenAnchors.has(a)) return null
    }
  }

  // Compute novelty across the 8-segment window (fraction of content words that are unique across the window).
  const seenWords = new Set()
  let totalWords = 0
  let novelWords = 0
  for (const s of recent) {
    const words = s.norm.match(WORD_RE) ?? []
    for (const w of words) {
      if (w.length < 3 || STOPWORDS.has(w)) continue
      totalWords++
      if (!seenWords.has(w)) {
        seenWords.add(w)
        novelWords++
      }
    }
  }

  if (totalWords >= 24 && novelWords / totalWords < 0.35) {
    return {
      signature: LOOP_SIGNATURES.PROGRESS_LEXICON_STALL,
      trimAt: baseOffset + recent[0].start,
      detail: `low novelty (${(novelWords / totalWords).toFixed(2)}) across 8 anchor-free segments`,
      repeatedUnit: recent[0].norm.slice(0, 50),
    }
  }
  return null
}

/**
 * Short-frame intent recycle:
 * Frames 12..59 normalized chars; >= 9 of 12 start with the same intent pattern;
 * <= 12 distinct phrasings; contiguous span <= 16 segments; no new concrete anchors.
 */
function detectShortFrameIntentRecycle(segments, baseOffset) {
  if (segments.length < 9) return null
  const span = segments.slice(-16)
  const shortFrames = span.filter((s) => s.norm.length >= 12 && s.norm.length <= 59)
  if (shortFrames.length < 9) return null

  const tail12 = shortFrames.slice(-12)
  const prefixCounts = new Map()
  const distinctPhrasings = new Set()
  const seenAnchors = new Set()
  for (const s of segments.slice(0, Math.max(0, segments.length - 16))) {
    for (const a of extractConcreteAnchors(s.raw)) seenAnchors.add(a)
  }

  let intentHits = 0
  let newAnchorCount = 0
  for (const frame of tail12) {
    distinctPhrasings.add(frame.norm)
    for (const a of extractConcreteAnchors(frame.raw)) {
      if (!seenAnchors.has(a)) {
        seenAnchors.add(a)
        newAnchorCount++
      }
    }
    const m = INTENT_PREFIX_RE.exec(frame.norm)
    if (m) {
      intentHits++
      const key = m[1].toLowerCase()
      prefixCounts.set(key, (prefixCounts.get(key) ?? 0) + 1)
    }
  }

  if (newAnchorCount > 1) return null

  let topPrefix = ''
  let topCount = 0
  for (const [k, v] of prefixCounts) {
    if (v > topCount) {
      topPrefix = k
      topCount = v
    }
  }

  if (topCount >= 9 && distinctPhrasings.size <= 12) {
    return {
      signature: LOOP_SIGNATURES.SHORT_FRAME_INTENT_RECYCLE,
      trimAt: baseOffset + tail12[0].start,
      detail: `${topCount}/${tail12.length} short frames recycle intent "${topPrefix}"`,
      repeatedUnit: topPrefix,
    }
  }
  return null
}

/**
 * Micro-frame recycle:
 * Frames 2..14 normalized chars, contains a letter, no digit, no concrete anchor,
 * attributed to their source line so structured list/heading lines break contiguity
 * and never contribute trailing verdict fragments (e.g. "- abc: fix. Fine.");
 * >= 12 of 14 contiguous frames qualify, <= 5 distinct phrasings,
 * >= 65% repeat with at least one phrasing appearing >= 3 times.
 */
function detectMicroFrameRecycle(text, baseOffset) {
  // Split recent tail line-by-line, then on sentence punctuation, to catch "Snapshot. Run. Now. Go."
  const winStart = Math.max(0, text.length - 500)
  const slice = text.slice(winStart)
  const rawFrames = []
  let lineStart = 0

  while (lineStart <= slice.length) {
    const nlIdx = slice.indexOf('\n', lineStart)
    const lineEnd = nlIdx === -1 ? slice.length : nlIdx
    const absLineStart =
      lineStart === 0 && winStart > 0 ? text.lastIndexOf('\n', winStart - 1) + 1 : winStart + lineStart
    const fullLine = text.slice(absLineStart, winStart + lineEnd)
    const trimmedLine = fullLine.trim()

    if (trimmedLine) {
      if (STRUCTURED_LIST_LINE_RE.test(fullLine) || /^[#>*\-+|]/.test(trimmedLine)) {
        rawFrames.length = 0
      } else {
        const seg = slice.slice(lineStart, lineEnd)
        const re = /[^.!?]+(?:[.!?]+|$)/g
        let m
        while ((m = re.exec(seg)) !== null) {
          const raw = m[0].trim()
          if (!raw) continue
          const norm = raw.replace(/[.!?,;:]+$/, '').toLowerCase().replace(/\s+/g, ' ').trim()
          if (!norm) continue
          rawFrames.push({ raw, norm, start: winStart + lineStart + m.index })
        }
      }
    }

    if (nlIdx === -1) break
    lineStart = nlIdx + 1
  }

  if (rawFrames.length < 12) return null
  const tail14 = rawFrames.slice(-14)
  const qualifying = tail14.filter(
    (f) =>
      f.norm.length >= 2 &&
      f.norm.length <= 14 &&
      LETTER_RE.test(f.norm) &&
      !DIGIT_RE.test(f.norm) &&
      extractConcreteAnchors(f.raw).size === 0,
  )

  if (qualifying.length < 12) return null

  const counts = new Map()
  for (const f of qualifying) {
    counts.set(f.norm, (counts.get(f.norm) ?? 0) + 1)
  }
  if (counts.size > 5) return null

  let repeatedOccurrences = 0
  let topUnit = ''
  let topCount = 0
  for (const [k, c] of counts) {
    if (c >= 2) repeatedOccurrences += c
    if (c > topCount) {
      topCount = c
      topUnit = k
    }
  }

  if (topCount >= 3 && repeatedOccurrences >= qualifying.length * 0.65) {
    return {
      signature: LOOP_SIGNATURES.MICRO_FRAME_RECYCLE,
      trimAt: baseOffset + qualifying[0].start,
      detail: `${qualifying.length}/${tail14.length} micro-frames (${counts.size} distinct, top=${topCount}x)`,
      repeatedUnit: topUnit,
    }
  }
  return null
}

/**
 * Intent-frame thrash:
 * Split last 1000 chars at intent mouths; >= 7 short intent frames (avg <= 90 chars),
 * low lexical novelty (< 0.45), a domain bigram repeats in >= 4 frames,
 * and no new concrete anchor in the last 4 frames.
 */
function detectIntentFrameThrash(text, baseOffset) {
  if (text.length < 180) return null
  const winStart = Math.max(0, text.length - 1000)
  const slice = text.slice(winStart)
  const parts = slice.split(INTENT_SPLIT_RE).map((s) => s.trim()).filter(Boolean)

  // Keep only frames that actually begin with an intent mouth.
  const intentFrames = parts.filter((p) => INTENT_PREFIX_RE.test(p))
  if (intentFrames.length < 7) return null

  // Thrashing frames are short and repetitive; long analytical paragraphs with occasional
  // "Let me..." transitions are legitimate reasoning.
  const avgLen = intentFrames.reduce((sum, f) => sum + f.length, 0) / intentFrames.length
  if (avgLen > 90) return null

  // Check concrete anchors in the last 4 intent frames against earlier text.
  const seenAnchors = extractConcreteAnchors(text.slice(0, winStart))
  for (const f of intentFrames.slice(0, -4)) {
    for (const a of extractConcreteAnchors(f)) seenAnchors.add(a)
  }
  for (const f of intentFrames.slice(-4)) {
    for (const a of extractConcreteAnchors(f)) {
      if (!seenAnchors.has(a)) return null
    }
  }

  // Count domain-content bigrams across intent frames (at most once per frame)
  // AND check lexical novelty so genuinely evolving reasoning is never flagged.
  const bigramFrames = new Map()
  const uniqueContentWords = new Set()
  let totalContentWords = 0
  for (const frame of intentFrames) {
    const words = (frame.toLowerCase().match(WORD_RE) ?? []).filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    const frameBigrams = new Set()
    for (let i = 0; i < words.length; i++) {
      totalContentWords++
      uniqueContentWords.add(words[i])
      if (i < words.length - 1) {
        frameBigrams.add(`${words[i]} ${words[i + 1]}`)
      }
    }
    for (const bg of frameBigrams) {
      bigramFrames.set(bg, (bigramFrames.get(bg) ?? 0) + 1)
    }
  }

  if (totalContentWords < 14 || uniqueContentWords.size / totalContentWords >= 0.45) {
    return null
  }

  let bestBigram = ''
  let bestCount = 0
  for (const [bg, count] of bigramFrames) {
    if (count > bestCount) {
      bestBigram = bg
      bestCount = count
    }
  }

  if (bestCount >= 4) {
    const firstFrameIdx = slice.indexOf(intentFrames[0])
    return {
      signature: LOOP_SIGNATURES.INTENT_FRAME_THRASH,
      trimAt: baseOffset + winStart + Math.max(0, firstFrameIdx),
      detail: `${intentFrames.length} intent frames; bigram "${bestBigram}" repeated in ${bestCount} frames`,
      repeatedUnit: bestBigram,
    }
  }
  return null
}

const MAX_WINDOW_CHARS = 4096
const SEGMENT_WINDOW_CHARS = 2800
const FAST_INTERVAL_CHARS = 32
const CHECK_INTERVAL_CHARS = 128

/**
 * Create a streaming loop detector for one channel ('text' | 'reasoning' | 'tool-input').
 *
 * @param {'text' | 'reasoning' | 'tool-input'} channel
 */
export function createChannelLoopDetector(channel) {
  const isToolInput = channel === 'tool-input'
  const isProseChannel = !isToolInput

  let buffer = ''
  let baseOffset = 0
  let fenceBeforeBuffer = null
  let charsSinceFastCheck = 0
  let charsSinceHeavyCheck = 0

  function runFastChecks() {
    const glyphHit = detectReplacementGlyphBurst(buffer, baseOffset)
    if (glyphHit) return { channel, ...glyphHit }

    const sigOverride = isToolInput ? LOOP_SIGNATURES.TOOL_INPUT_LOOP : null

    const lowDiv = detectLowDiversityTail(buffer, baseOffset, isProseChannel)
    if (lowDiv) return { channel, ...lowDiv, signature: sigOverride ?? lowDiv.signature }

    const verbatim = detectVerbatimTailRepeat(buffer, baseOffset, isProseChannel, sigOverride)
    if (verbatim) return { channel, ...verbatim }

    return null
  }

  function runHeavyChecks() {
    const sigOverride = isToolInput ? LOOP_SIGNATURES.TOOL_INPUT_LOOP : null

    const wsRepeat = detectWhitespaceCollapseRepeat(buffer, baseOffset, isProseChannel, sigOverride)
    if (wsRepeat) return { channel, ...wsRepeat }

    const rawSegStart = Math.max(0, buffer.length - SEGMENT_WINDOW_CHARS)
    const nlBeforeSeg = rawSegStart > 0 ? buffer.lastIndexOf('\n', rawSegStart - 1) : -1
    const segStart = nlBeforeSeg !== -1 && rawSegStart - (nlBeforeSeg + 1) <= 512 ? nlBeforeSeg + 1 : rawSegStart
    const segSlice = buffer.slice(segStart)
    const segBase = baseOffset + segStart

    const fenceAtSegStart = isProseChannel
      ? advanceFenceState(buffer.slice(0, segStart), fenceBeforeBuffer)
      : null
    const analysisText = isProseChannel ? maskFencesAndQuotes(segSlice, fenceAtSegStart) : segSlice
    const segments = splitSegments(analysisText)

    const nearDup = detectNearDuplicateSegments(segments, segBase, sigOverride, isProseChannel)
    if (nearDup) return { channel, ...nearDup }

    if (isProseChannel && !isTailQuotedOrFenced(buffer, fenceBeforeBuffer)) {
      const lexStall = detectProgressLexiconStall(segments, segBase)
      if (lexStall) return { channel, ...lexStall }

      const shortIntent = detectShortFrameIntentRecycle(segments, segBase)
      if (shortIntent) return { channel, ...shortIntent }

      const microFrame = detectMicroFrameRecycle(analysisText, segBase)
      if (microFrame) return { channel, ...microFrame }

      const intentThrash = detectIntentFrameThrash(analysisText, segBase)
      if (intentThrash) return { channel, ...intentThrash }
    }

    return null
  }

  /**
   * Feed a delta and return a hit object or `null`.
   * @param {string} delta
   */
  function push(delta) {
    if (!delta) return null
    buffer += delta
    charsSinceFastCheck += delta.length
    charsSinceHeavyCheck += delta.length

    if (buffer.length > MAX_WINDOW_CHARS) {
      const minDrop = buffer.length - MAX_WINDOW_CHARS
      const nlAt = buffer.indexOf('\n', minDrop)
      const drop = nlAt !== -1 && nlAt < buffer.length - 1024 ? nlAt + 1 : minDrop
      if (isProseChannel) {
        fenceBeforeBuffer = advanceFenceState(buffer.slice(0, drop), fenceBeforeBuffer)
      }
      buffer = buffer.slice(drop)
      baseOffset += drop
    }

    if (charsSinceFastCheck >= FAST_INTERVAL_CHARS || delta.includes('\uFFFD')) {
      charsSinceFastCheck = 0
      const fastHit = runFastChecks()
      if (fastHit) return fastHit
    }

    const hasNewline = delta.includes('\n')
    if (charsSinceHeavyCheck < CHECK_INTERVAL_CHARS && !(hasNewline && charsSinceHeavyCheck >= 32)) {
      return null
    }
    charsSinceHeavyCheck = 0

    return runHeavyChecks()
  }

  function classify() {
    return runFastChecks() ?? runHeavyChecks()
  }

  return {
    channel,
    push,
    classify,
  }
}

/**
 * Convenience bundle managing independent text, reasoning, and per-index tool-input detectors.
 */
export function createStreamLoopDetectors() {
  const text = createChannelLoopDetector('text')
  const reasoning = createChannelLoopDetector('reasoning')
  const toolInputs = new Map()

  return {
    text,
    reasoning,
    forToolCall(index) {
      let det = toolInputs.get(index)
      if (!det) {
        det = createChannelLoopDetector('tool-input')
        toolInputs.set(index, det)
      }
      return det
    },
  }
}
