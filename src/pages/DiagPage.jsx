import React, { useState } from 'react'

export default function DiagPage() {
  const [lines, setLines] = useState([])
  const [running, setRunning] = useState(false)
  const log = (msg) => setLines(prev => [...prev, `${new Date().toISOString().slice(11, 23)}  ${msg}`])

  const run = async () => {
    setLines([])
    setRunning(true)
    const t0 = Date.now()
    const mark = (msg) => log(`[${Date.now() - t0}ms] ${msg}`)
    let audio = null
    try {
      mark(`ua=${navigator.userAgent}`)
      const st = await fetch('/api/auth/status', { credentials: 'include' })
      mark(`auth/status -> ${st.status}`)
      const feed = await fetch('/api/ym/feed', { credentials: 'include' })
      const fd = await feed.json().catch(() => null)
      const blocks = fd?.blocks || []
      let track = null
      for (const b of blocks) {
        const list = b?.data?.items || b?.items || []
        for (const it of list) {
          const t = it?.track || (it?.id ? it : null)
          if (t?.id) { track = t; break }
        }
        if (track) break
      }
      if (!track) { mark('No track found in feed'); return }
      mark(`track=${track.id} "${track.title}"`)
      const dResp = await fetch(`/api/track/${track.id}/direct`, { credentials: 'include' })
      mark(`track/direct -> ${dResp.status}`)
      const d = await dResp.json().catch(() => null)
      mark(`direct url=${d?.url ? 'yes' : 'no'} err=${d?.error || ''}`)

      audio = document.createElement('audio')
      audio.preload = 'none'
      audio.setAttribute('playsinline', '')
      audio.setAttribute('webkit-playsinline', '')
      audio.style.cssText = 'position:fixed;left:-2px;top:-2px;width:1px;height:1px;opacity:0;pointer-events:none;'
      document.body.appendChild(audio)
      for (const ev of ['loadstart', 'loadedmetadata', 'loadeddata', 'canplay', 'canplaythrough', 'playing', 'waiting', 'stalled', 'pause', 'ended', 'error']) {
        audio.addEventListener(ev, () => {
          mark(`audio event: ${ev}${ev === 'error' ? ` code=${audio.error?.code} msg=${audio.error?.message || ''}` : ''} readyState=${audio.readyState} paused=${audio.paused} t=${audio.currentTime.toFixed(2)}`)
          if (ev === 'playing') setTimeout(() => { try { audio.pause() } catch {} }, 2500)
        })
      }
      mark('setting src and calling play()...')
      audio.src = `/api/audio/${encodeURIComponent(track.id)}`
      const p = audio.play()
      if (p && typeof p.then === 'function') {
        await p.then(() => mark('play() resolved'), err => mark(`play() rejected: ${err?.name} ${err?.message || ''}`))
      } else mark('play() returned no promise')
      await new Promise(r => setTimeout(r, 12000))
      mark(`final: paused=${audio.paused} readyState=${audio.readyState} networkState=${audio.networkState} err=${audio.error?.code || '-'}`)
    } catch (e) {
      mark(`EXCEPTION ${e?.message || e}`)
    } finally {
      if (audio) { try { audio.pause(); audio.src = ''; audio.remove() } catch {} }
      setRunning(false)
    }
  }

  return (
    <div style={{ padding: 24, maxWidth: 900 }}>
      <h2>Диагностика воспроизведения</h2>
      <p style={{ opacity: .75 }}>Нажмите кнопку на телефоне и сообщите результат, если песни не играют.</p>
      <button className="btn btn-primary" onClick={run} disabled={running}>{running ? 'Проверка…' : 'Проверить воспроизведение'}</button>
      <pre style={{ marginTop: 16, padding: 16, borderRadius: 12, background: 'rgba(128,128,128,.12)', whiteSpace: 'pre-wrap', fontSize: 12, lineHeight: 1.6 }}>
        {lines.join('\n') || 'Лог пуст'}
      </pre>
    </div>
  )
}
