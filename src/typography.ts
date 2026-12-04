export type TypographyPrefs = {
  latinFont: string
  cjkFont: string
  fontSize: number
}

export const TYPOGRAPHY_STORAGE_KEY = 'ominihive:typography'
export const MIN_FONT_SIZE = 12
export const MAX_FONT_SIZE = 18

export const DEFAULT_TYPOGRAPHY: TypographyPrefs = {
  latinFont: 'google-sans-code',
  cjkFont: 'ma-shan-zheng',
  fontSize: 14
}

export const LATIN_FONT_OPTIONS: Array<{ id: string; label: string; stack: string }> = [
  { id: 'google-sans-code', label: 'Google Sans Code（默认）', stack: '"Google Sans Code Variable", "Google Sans Code"' },
  { id: 'system', label: '系统默认（SF Pro / Segoe UI）', stack: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI"' },
  { id: 'helvetica', label: '无衬线（Helvetica / Arial）', stack: '"Helvetica Neue", Arial' },
  { id: 'georgia', label: '衬线（Georgia）', stack: 'Georgia, "Times New Roman"' }
]

export const CJK_FONT_OPTIONS: Array<{ id: string; label: string; stack: string }> = [
  { id: 'ma-shan-zheng', label: 'Ma Shan Zheng（马善政楷书）', stack: '"Ma Shan Zheng"' },
  { id: 'system', label: '系统默认（苹方 / 微软雅黑）', stack: '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei"' },
  { id: 'songti', label: '宋体（Songti SC / SimSun）', stack: '"Songti SC", "Noto Serif SC", SimSun' },
  { id: 'kaiti', label: '楷体（Kaiti SC / KaiTi）', stack: '"Kaiti SC", "STKaiti", KaiTi' }
]

export function clampFontSize(raw: unknown): number {
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_TYPOGRAPHY.fontSize
  return Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(n)))
}

export function normalizeTypography(raw: Partial<TypographyPrefs> | null | undefined): TypographyPrefs {
  const latinFont = LATIN_FONT_OPTIONS.some(o => o.id === raw?.latinFont)
    ? String(raw?.latinFont)
    : DEFAULT_TYPOGRAPHY.latinFont
  const cjkFont = CJK_FONT_OPTIONS.some(o => o.id === raw?.cjkFont)
    ? String(raw?.cjkFont)
    : DEFAULT_TYPOGRAPHY.cjkFont
  return {
    latinFont,
    cjkFont,
    fontSize: clampFontSize(raw?.fontSize)
  }
}

export function loadTypography(): TypographyPrefs {
  try {
    const raw = localStorage.getItem(TYPOGRAPHY_STORAGE_KEY)
    if (!raw) return DEFAULT_TYPOGRAPHY
    return normalizeTypography(JSON.parse(raw))
  } catch {
    return DEFAULT_TYPOGRAPHY
  }
}

export function saveTypography(prefs: TypographyPrefs): void {
  try {
    localStorage.setItem(TYPOGRAPHY_STORAGE_KEY, JSON.stringify(normalizeTypography(prefs)))
  } catch {}
}

export function buildSansFontStack(prefs: TypographyPrefs): string {
  const norm = normalizeTypography(prefs)
  const latin = LATIN_FONT_OPTIONS.find(o => o.id === norm.latinFont)?.stack || LATIN_FONT_OPTIONS[0].stack
  const cjk = CJK_FONT_OPTIONS.find(o => o.id === norm.cjkFont)?.stack || CJK_FONT_OPTIONS[0].stack
  return `${latin}, ${cjk}, -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`
}

export function buildMonoFontStack(prefs: TypographyPrefs): string {
  const norm = normalizeTypography(prefs)
  const latin = LATIN_FONT_OPTIONS.find(o => o.id === norm.latinFont)?.stack || LATIN_FONT_OPTIONS[0].stack
  const cjk = CJK_FONT_OPTIONS.find(o => o.id === norm.cjkFont)?.stack || CJK_FONT_OPTIONS[0].stack
  return `${latin}, ${cjk}, "SF Mono", Menlo, Monaco, Consolas, monospace`
}

export function applyTypography(prefs: TypographyPrefs): void {
  if (typeof document === 'undefined') return
  const norm = normalizeTypography(prefs)
  const root = document.documentElement
  root.style.setProperty('--font-sans', buildSansFontStack(norm))
  root.style.setProperty('--font-mono', buildMonoFontStack(norm))
  root.style.setProperty('--font-size-base', `${norm.fontSize}px`)
}
