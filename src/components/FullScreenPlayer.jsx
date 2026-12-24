import React, { useEffect, useState } from 'react'
import { X, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat1, Mic, Disc3, Heart, Volume2 } from 'lucide-react'
import { getTrackLyrics, coverUrl } from '../api.js'

export default function FullScreenPlayer({ player, onClose }) {
  const t = player.current
  const [lyrics, setLyrics] = useState('')
  const [loadingLyrics, setLoadingLyrics] = useState(false)
  const [tab, setTab] = useState('cover')

  useEffect(() => {
    if (!t?.id) return
    setLoadingLyrics(true)
    setLyrics('')
    getTrackLyrics(t.id)
      .then(text => setLyrics(text))
      .catch(() => setLyrics('Не удалось загрузить текст песни'))
      .finally(() => setLoadingLyrics(false))
  }, [t?.id])

  if (!t) return null
  const isLiked = player.isLiked(t.id)
  const cover = t.coverBig || t.cover || coverUrl(t.coverUri, 600)

  return (
    <div className="fs-player-overlay">
      <div className="fs-backdrop" style={{ backgroundImage: `url(${cover})` }} />
      <div className="fs-content">
        <div className="fs-header">
          <div className="fs-tabs">
            <button className={`fs-tab ${tab==='cover'?'is-active':''}`} onClick={()=>setTab('cover')}>Плеер</button>
            <button className={`fs-tab ${tab==='lyrics'?'is-active':''}`} onClick={()=>setTab('lyrics')}>
              <Mic size={16} /> Текст песни
            </button>
          </div>
          <button className="fs-close" onClick={onClose} title="Закрыть">
            <X size={24} />
          </button>
        </div>
        <div className="fs-body">
          {tab === 'cover' ? (
            <div className="fs-cover-pane">
              <div className="fs-cover-art"><img src={cover} alt={t.title} /></div>
              <div className="fs-meta-row">
                <div className="fs-info">
                  <div className="fs-title" title={t.title}>{t.title}</div>
                  <div className="fs-artist">{t.artistText}</div>
                </div>
                <button className={`icon-btn like-btn ${isLiked?'is-liked':''}`} onClick={() => player.toggleLike(t)}>
                  <Heart size={24} fill={isLiked?'currentColor':'none'} />
                </button>
              </div>
            </div>
          ) : (
            <div className="fs-lyrics-pane">
              <div className="fs-lyrics-title">{t.title} — {t.artistText}</div>
              <div className="fs-lyrics-box">
                {loadingLyrics ? <div className="spinner" style={{margin:'40px auto'}} /> : <pre className="fs-lyrics-text">{lyrics}</pre>}
              </div>
            </div>
          )}
        </div>
        <div className="fs-footer">
          <div className="fs-fx-row">
            <span style={{fontSize:12, fontWeight:600, color:'var(--muted)'}}>Эффект:</span>
            <div className="fx-switch mobile-fx">
              {player.FX_MODES.map(m => (
                <button key={m.id} className={player.fxMode === m.id ? 'is-active' : ''} onClick={() => player.setFxMode(m.id)}>
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <div className="fs-progress-row">
            <span className="time">{player.fmtTime(player.progress)}</span>
            <input className="range" type="range" min={0} max={player.duration || 0} step={0.5}
              value={Math.min(player.progress, player.duration || 0)} onChange={(e) => player.seek(Number(e.target.value))}
              style={{'--p': `${(player.progress / (player.duration || 1)) * 100}%`}} />
            <span className="time r">{player.fmtTime(player.duration)}</span>
          </div>
          <div className="fs-controls">
            <button className={`icon-btn ${player.shuffle?'is-on':''}`} onClick={() => player.setShuffle(v=>!v)}><Shuffle size={20} /></button>
            <button className="icon-btn" onClick={player.prev} disabled={!t}><SkipBack size={26} fill="currentColor" /></button>
            <button className="play-main fs-play" onClick={player.togglePlay}>
              {player.isPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" style={{marginLeft:2}} />}
            </button>
            <button className="icon-btn" onClick={player.next} disabled={!t}><SkipForward size={26} fill="currentColor" /></button>
            <button className={`icon-btn ${player.repeat?'is-on':''}`} onClick={() => player.setRepeat(v=>!v)}><Repeat1 size={20} /></button>
          </div>
        </div>
      </div>
    </div>
  )
}
