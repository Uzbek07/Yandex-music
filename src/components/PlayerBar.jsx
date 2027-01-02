import React, { useState } from 'react'
import { Play, Pause, SkipBack, SkipForward, Shuffle, Repeat1, Volume2, Volume1, VolumeX, Heart, Music2, Maximize2, LoaderCircle, Radio, ListMusic } from 'lucide-react'
import { Link } from 'react-router-dom'
import { usePlayer } from '../store.jsx'
import FullScreenPlayer from './FullScreenPlayer.jsx'
import QueuePanel from './QueuePanel.jsx'

function fmt(sec) {
  if (!isFinite(sec) || sec < 0) return '0:00'
  const m = Math.floor(sec/60); const s = Math.floor(sec%60)
  return `${m}:${String(s).padStart(2,'0')}`
}

export default function PlayerBar() {
  const p = usePlayer()
  const t = p.current
  const [fsOpen, setFsOpen] = useState(false)
  const [queueOpen, setQueueOpen] = useState(false)

  const title = t ? t.title : 'Трек не выбран'
  const artist = t ? t.artistText : 'Выберите музыку для воспроизведения'
  const pct = p.duration > 0 ? Math.min(100, (p.progress / p.duration) * 100) : 0
  const liked = t ? p.isLiked(t.id) : false
  const volPct = Math.round(p.volume * 100)
  const VolIcon = p.volume === 0 ? VolumeX : p.volume < 0.5 ? Volume1 : Volume2

  return (
    <>
      <div className={`player-bar ${p.isBuffering ? 'is-buffering' : ''}`}>
        <div className="player-left" onClick={() => t && setFsOpen(true)} style={{cursor: t ? 'pointer' : 'default'}} title={t ? 'Открыть плеер и текст' : ''}>
          <div className="cover">
            {t?.cover ? <img src={t.cover} alt="" /> : <Music2 size={24} />}
            <div className="cover-expand-overlay"><Maximize2 size={16} /></div>
          </div>
          <div className="meta">
            <div className="title" title={title}>{title}</div>
            <div className="artist" title={artist}>
              {artist}
              {p.isBuffering ? <span className="player-buffering-inline"> • загрузка…</span> : ''}
            </div>
          </div>
          <button className={`icon-btn like-btn ${liked?'is-liked':''}`} onClick={(e) => { e.stopPropagation(); t && p.toggleLike(t); }} disabled={!t} title={liked?"Убрать из любимых":"Мне нравится"}>
            <Heart size={20} fill={liked?'currentColor':'none'} />
          </button>
        </div>

        <div className="player-center">
          <div className="player-controls">
            <button className={`icon-btn ${p.waveActive?'is-on':''}`} onClick={() => p.waveActive ? p.stopWave() : p.startWave()} title={p.waveActive ? 'Остановить «Мою волну»' : 'Включить «Мою волну»'} aria-pressed={!!p.waveActive}>
              <Radio size={18} />
            </button>
            <button className={`icon-btn ${p.shuffle?'is-on':''}`} onClick={() => p.setShuffle(v=>!v)} title="Перемешать" aria-pressed={p.shuffle}>
              <Shuffle size={18} />
            </button>
            <button className="icon-btn" onClick={p.prev} disabled={!t} title="Предыдущий">
              <SkipBack size={20} fill="currentColor" />
            </button>
            <button className="play-main" onClick={p.togglePlay} disabled={!t} title={p.isPlaying?'Пауза':'Играть'}>
              {p.isBuffering ? <LoaderCircle size={20} className="spin" /> : (p.isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{marginLeft:2}} />)}
            </button>
            <button className="icon-btn" onClick={p.next} disabled={!t} title="Следующий">
              <SkipForward size={20} fill="currentColor" />
            </button>
            <button className={`icon-btn ${p.repeat?'is-on':''}`} onClick={() => p.setRepeat(v=>!v)} title="Повтор" aria-pressed={p.repeat}>
              <Repeat1 size={18} />
            </button>
          </div>
          <div className="player-progress">
            <span className="time">{fmt(p.progress)}</span>
            <input className="range" type="range" min={0} max={p.duration || 0} step={0.5}
              value={Math.min(p.progress, p.duration || 0)} onChange={(e) => p.seek(Number(e.target.value))}
              style={{'--p': `${pct}%`}} disabled={!t} />
            <span className="time r">{fmt(p.duration)}</span>
          </div>
        </div>

        {/* Только на телефоне: пауза и «вперёд» без открытия плеера на весь экран */}
        <div className="player-mini">
          <button className="play-main" onClick={p.togglePlay} disabled={!t} aria-label={p.isPlaying ? 'Пауза' : 'Играть'}>
            {p.isBuffering ? <LoaderCircle size={20} className="spin" /> : (p.isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" style={{marginLeft:2}} />)}
          </button>
          <button className="icon-btn" onClick={p.next} disabled={!t} aria-label="Следующий">
            <SkipForward size={22} fill="currentColor" />
          </button>
        </div>

        <div className="player-right">
          <button className={`icon-btn ${queueOpen?'is-on':''}`} onClick={() => setQueueOpen(v => !v)} disabled={!t} title="Очередь" aria-pressed={queueOpen}>
            <ListMusic size={18} />
          </button>
          <div className="fx-switch" role="group" aria-label="Эффект звука">
            {p.FX_MODES.map(m => (
              <button key={m.id} className={p.fxMode === m.id ? 'is-active' : ''}
                onClick={() => p.setFxMode(m.id)} aria-pressed={p.fxMode === m.id}
                title={m.id === 'off' ? 'Без эффекта' : `Эффект ${m.label}`}>
                {m.label}
              </button>
            ))}
          </div>
          <div className="vol-wrap">
            <button className="icon-btn" onClick={() => p.setVolume(p.volume === 0 ? 0.8 : 0)} title="Громкость">
              <VolIcon size={18} />
            </button>
            <input className="range vol" type="range" min={0} max={1} step={0.01}
              value={p.volume} onChange={(e) => p.setVolume(Number(e.target.value))} style={{'--p': `${volPct}%`}} />
          </div>
        </div>
      </div>

      {fsOpen && <FullScreenPlayer player={p} onClose={() => setFsOpen(false)} onQueue={() => setQueueOpen(true)} />}
      {queueOpen && t && <QueuePanel player={p} onClose={() => setQueueOpen(false)} />}
    </>
  )
}
