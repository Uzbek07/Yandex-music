// Пространственные эффекты (Hall / Club / Studio) на Web Audio API.
// Звук берётся напрямую из <audio> (same-origin /api/audio), поэтому CORS не мешает.

export const FX_MODES = [
  { id: 'off', label: 'Обычный' },
  { id: 'hall', label: 'Hall' },
  { id: 'club', label: 'Club' },
  { id: 'studio', label: 'Studio' },
]

const PRESETS = {
  off:    { dry: 1.0, wet: 0.0,  decay: 1.0, damping: 6000, wetGain: 1 },
  hall:   { dry: 1.0, wet: 0.36, decay: 2.9, damping: 5200, wetGain: 1.1 },
  club:   { dry: 1.0, wet: 0.26, decay: 1.4, damping: 7200, wetGain: 1.1 },
  studio: { dry: 1.0, wet: 0.14, decay: 0.55, damping: 9000, wetGain: 1.2 },
}

// Генерируем стерео импульсную характеристику зала: ранние отражения + рассеянный затухающий хвост.
function makeImpulse(ctx, { seconds, decay, damping, seed }) {
  const rate = ctx.sampleRate
  const len = Math.max(1, Math.floor(rate * seconds))
  const buf = ctx.createBuffer(2, len, rate)
  const taps = [0.013, 0.021, 0.032, 0.047, 0.068, 0.094].map((t, i) => ({
    t, amp: 0.55 / (i + 1.2),
  }))
  const preDelay = Math.floor(rate * 0.022)
  const lpCoef = Math.min(0.95, Math.exp(-2 * Math.PI * damping / rate))
  let s = seed >>> 0
  const rand = () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return (s / 4294967296) * 2 - 1
  }
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch)
    let lp = 0
    let energy = 0
    for (let i = preDelay; i < len; i++) {
      const t = (i - preDelay) / rate
      const env = Math.exp((-3.2 * t) / Math.max(0.01, decay))
      lp = lp * lpCoef + rand() * (1 - lpCoef)
      d[i] = lp * env
      energy += d[i] * d[i]
    }
    // Ранние отражения (чуть разные для левого и правого канала -> объём)
    for (let k = 0; k < taps.length; k++) {
      const idx = Math.floor(rate * (taps[k].t + ch * 0.0027 * (k % 2 ? 1 : -1)))
      if (idx >= 0 && idx < len) d[idx] += taps[k].amp * (k % 2 ? (ch ? -1 : 1) : 1)
      energy += taps[k].amp * taps[k].amp
    }
    // Нормализация по энергии, чтобы громкость эффекта не «взрывалась»
    const norm = 1 / Math.max(0.0001, Math.sqrt(energy))
    for (let i = 0; i < len; i++) d[i] *= norm
  }
  return buf
}

export function createAudioFx(audioEl) {
  const Ctx = window.AudioContext || window.webkitAudioContext
  if (!Ctx) throw new Error('Web Audio API unavailable')
  const ctx = new Ctx()
  const source = ctx.createMediaElementSource(audioEl)
  const dry = ctx.createGain()
  const wet = ctx.createGain()
  const convolver = ctx.createConvolver()
  const tone = ctx.createBiquadFilter()
  const master = ctx.createGain()
  const limiter = ctx.createDynamicsCompressor()
  limiter.threshold.value = -2
  limiter.knee.value = 6
  limiter.ratio.value = 8
  limiter.attack.value = 0.003
  limiter.release.value = 0.12

  tone.type = 'lowpass'
  tone.frequency.value = 5200
  tone.Q.value = 0.4

  const impulses = {
    hall: makeImpulse(ctx, { seconds: 3.0, decay: 2.9, damping: 5200, seed: 0x51a11 }),
    club: makeImpulse(ctx, { seconds: 1.5, decay: 1.4, damping: 7200, seed: 0xc1a07 }),
    studio: makeImpulse(ctx, { seconds: 0.65, decay: 0.55, damping: 9000, seed: 0x570d10 }),
  }
  convolver.buffer = impulses.hall

  source.connect(dry)
  source.connect(convolver)
  convolver.connect(tone)
  tone.connect(wet)
  dry.connect(master)
  wet.connect(master)
  master.connect(limiter)
  limiter.connect(ctx.destination)

  let mode = 'off'
  function setMode(next) {
    const p = PRESETS[next] || PRESETS.off
    mode = PRESETS[next] ? next : 'off'
    const now = ctx.currentTime
    dry.gain.setTargetAtTime(p.dry, now, 0.03)
    wet.gain.setTargetAtTime(p.wet * p.wetGain, now, 0.03)
    if (impulses[mode]) {
      convolver.buffer = impulses[mode]
      tone.frequency.setTargetAtTime(p.damping, now, 0.03)
    }
  }
  function setVolume(v) {
    const x = Math.min(1, Math.max(0, Number(v) || 0))
    // Default app volume is 0.9: normalize so effects play at full level and
    // never sound quieter than "Обычный" (iOS ignores audio.volume).
    const gain = Math.min(1, x / 0.9)
    master.gain.setTargetAtTime(gain, ctx.currentTime, 0.02)
  }
  function resume() {
    if (ctx.state === 'suspended') return ctx.resume().catch(() => {})
    return Promise.resolve()
  }
  setMode(mode)
  return { ctx, setMode, setVolume, resume, get mode() { return mode } }
}
