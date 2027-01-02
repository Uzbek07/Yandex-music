// Цвета сайта берутся из обложки играющей песни.
// Считаем в OKLCH: там одинаковая яркость выглядит одинаково у любого оттенка,
// поэтому текст остаётся читаемым и на жёлтой, и на синей обложке.

export const DEFAULT_COLOR = { h: 70, c: 0.11 }
const SAVED_KEY = 'ym-cover-color'

const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)
const toGamma = (v) => (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055)

export function rgbToOklch(r, g, b) {
  const R = toLinear(r / 255), G = toLinear(g / 255), B = toLinear(b / 255)
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B)
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B)
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B)
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s
  const bb = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
  return { L, c: Math.hypot(a, bb), h: (Math.atan2(bb, a) * 180 / Math.PI + 360) % 360 }
}

function oklchToHex(L, c, h) {
  // Слишком насыщенный цвет экран показать не может: убавляем насыщенность, яркость не трогаем.
  for (let k = c; ; k -= 0.004) {
    const chroma = Math.max(0, k)
    const a = chroma * Math.cos(h * Math.PI / 180), b = chroma * Math.sin(h * Math.PI / 180)
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ]
    if (chroma === 0 || rgb.every(v => v >= -0.0005 && v <= 1.0005)) {
      return '#' + rgb.map(v => Math.round(255 * toGamma(Math.min(1, Math.max(0, v)))).toString(16).padStart(2, '0')).join('')
    }
  }
}

// [яркость, насыщенность]
const DARK = {
  'bg': [0.22, 0.046], 'bg-elev': [0.26, 0.056], 'surface': [0.265, 0.054], 'surface-2': [0.3, 0.06],
  'surface-3': [0.35, 0.066], 'field': [0.3, 0.06], 'border': [0.345, 0.06],
  'text': [0.965, 0.014], 'text-2': [0.87, 0.035], 'muted': [0.765, 0.05], 'quiet': [0.69, 0.05],
  'accent': [0.8, 0.13], 'accent-fill': [0.8, 0.13], 'accent-soft': [0.335, 0.07], 'on-accent': [0.2, 0.05],
}
const LIGHT = {
  'bg': [0.972, 0.014], 'bg-elev': [0.99, 0.006], 'surface': [0.995, 0.003], 'surface-2': [0.945, 0.022],
  'surface-3': [0.905, 0.034], 'field': [0.94, 0.024], 'border': [0.9, 0.026],
  'text': [0.22, 0.03], 'text-2': [0.4, 0.045], 'muted': [0.47, 0.045], 'quiet': [0.52, 0.045],
  'accent': [0.48, 0.14], 'accent-fill': [0.48, 0.14], 'accent-soft': [0.925, 0.045], 'on-accent': [0.99, 0.005],
}

export function buildPalette({ h, c }) {
  const strength = Math.min(1, c / 0.1) // серая обложка — почти серый сайт
  const make = (table) => Object.fromEntries(Object.entries(table).map(([k, [L, chroma]]) => [k, oklchToHex(L, chroma * strength, h)]))
  return { dark: make(DARK), light: make(LIGHT) }
}

const toCss = (vars) => Object.entries(vars).map(([k, v]) => `--${k}:${v}`).join(';')

export function paletteCss(color) {
  const { dark, light } = buildPalette(color)
  const bar = toCss({ 'bar-accent': dark.accent, 'on-bar-accent': dark['on-accent'] }) // плеер чёрный в обеих темах
  return `:root{${bar}}:root[data-theme="light"]{${toCss(light)}}:root[data-theme="dark"],:root .fs-player-overlay{${toCss(dark)}}`
}

// Самый заметный оттенок картинки, а не средний: среднее почти всегда выходит бурым.
export function dominantColor(data) {
  const BINS = 24
  const bins = Array.from({ length: BINS }, () => ({ w: 0, x: 0, y: 0, c: 0 }))
  let total = 0, colored = 0
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 128) continue
    total++
    const { L, c, h } = rgbToOklch(data[i], data[i + 1], data[i + 2])
    if (c < 0.035 || L < 0.15 || L > 0.97) continue
    colored++
    const bin = bins[Math.floor(h / (360 / BINS)) % BINS]
    bin.w += c; bin.c += c * c
    bin.x += c * Math.cos(h * Math.PI / 180); bin.y += c * Math.sin(h * Math.PI / 180)
  }
  if (!total || colored / total < 0.04) return { h: DEFAULT_COLOR.h, c: 0 }
  const around = (i) => [-1, 0, 1].map(d => bins[(i + d + BINS) % BINS])
  const sum = (i, key) => around(i).reduce((s, b) => s + b[key], 0)
  let best = 0
  for (let i = 1; i < BINS; i++) if (sum(i, 'w') > sum(best, 'w')) best = i
  return {
    h: Math.round((Math.atan2(sum(best, 'y'), sum(best, 'x')) * 180 / Math.PI + 360) % 360),
    c: Math.round(1000 * sum(best, 'c') / sum(best, 'w')) / 1000,
  }
}

const known = new Map() // адрес обложки -> цвет

export function colorOfCover(url) {
  if (known.has(url)) return Promise.resolve(known.get(url))
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onerror = () => reject(new Error('cover failed'))
    img.onload = () => {
      try {
        const size = 40
        const canvas = document.createElement('canvas')
        canvas.width = canvas.height = size
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(img, 0, 0, size, size)
        const color = dominantColor(ctx.getImageData(0, 0, size, size).data)
        if (known.size > 300) known.clear()
        known.set(url, color)
        resolve(color)
      } catch (e) { reject(e) }
    }
    img.src = url
  })
}

// Цвет строки состояния телефона — под фон сайта.
export function syncThemeColor() {
  const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()
  if (bg) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg)
}

export function applyColor(color, { save = true } = {}) {
  let el = document.getElementById('cover-color')
  if (!el) {
    el = document.createElement('style')
    el.id = 'cover-color'
  }
  el.textContent = paletteCss(color)
  document.head.appendChild(el) // последним, чтобы перекрыть стандартные цвета
  syncThemeColor()
  if (save) try { localStorage.setItem(SAVED_KEY, JSON.stringify(color)) } catch {}
}

// Прошлый цвет сразу при открытии, чтобы сайт не мигал.
export function restoreColor() {
  try {
    const c = JSON.parse(localStorage.getItem(SAVED_KEY))
    if (Number.isFinite(c?.h) && Number.isFinite(c?.c)) applyColor(c, { save: false })
  } catch {}
}
