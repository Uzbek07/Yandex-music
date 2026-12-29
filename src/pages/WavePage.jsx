import React, { useEffect, useState } from 'react'
import { Radio, Play, Square, Sparkles } from 'lucide-react'
import { usePlayer } from '../store.jsx'
import TrackList from '../components/TrackList.jsx'

export default function WavePage() {
  const p = usePlayer()
  const [starting, setStarting] = useState(false)

  useEffect(() => { p.prefetchWave?.().catch(() => {}) }, [p.prefetchWave])

  const onStart = async () => {
    if (starting) return
    setStarting(true)
    try { await p.startWave() } finally { setStarting(false) }
  }

  const queue = p.queue || []
  const idx = Math.max(0, p.index)
  const upcoming = queue.slice(idx)

  return (
    <div>
      <div className="wave-hero">
        <div className="wave-icon"><Radio size={46} /></div>
        <div className="wave-info">
          <div className="wave-badge"><Sparkles size={14} /> Персональный поток</div>
          <h1 className="page-title" style={{ margin: '8px 0 6px' }}>Моя волна</h1>
          <p style={{ opacity: .78, margin: 0 }}>
            Бесконечный поток под ваши вкусы: треки подбираются автоматически и подгружаются по мере воспроизведения.
          </p>
          <div style={{ display: 'flex', gap: 12, marginTop: 20, flexWrap: 'wrap' }}>
            {p.waveActive ? (
              <>
                <button className="btn btn-primary" onClick={p.togglePlay}>
                  <Play size={18} fill="currentColor" /> {p.isPlaying ? 'Пауза' : 'Продолжить волну'}
                </button>
                <button className="btn btn-ghost" onClick={p.stopWave}>
                  <Square size={16} /> Остановить волну
                </button>
              </>
            ) : (
              <button className="btn btn-primary" onClick={onStart} disabled={starting}>
                <Play size={18} fill="currentColor" /> {starting ? 'Подбираем треки…' : 'Включить мою волну'}
              </button>
            )}
          </div>
        </div>
      </div>

      {p.waveActive && (
        <div className="section" style={{ marginTop: 28 }}>
          <div className="section-head"><h2>В волне</h2><span className="page-sub">{upcoming.length} треков в очереди</span></div>
          {upcoming.length > 0 ? (
            <TrackList tracks={upcoming} queue={queue} />
          ) : (
            <div className="empty"><p>Подбираем следующие треки…</p></div>
          )}
        </div>
      )}
    </div>
  )
}
