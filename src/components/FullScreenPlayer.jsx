import React, { useEffect, useRef, useState } from 'react'
import { X, Play, Pause, SkipBack, SkipForward, Shuffle, Repeat1, Mic, Heart, LoaderCircle, ListMusic } from 'lucide-react'
import { getTrackLyrics, coverUrl } from '../api.js'

const WIDE = '(min-width: 1000px) and (min-height: 560px)'

function useWide() {
  const [wide, setWide] = useState(() => !!window.matchMedia?.(WIDE).matches)
  useEffect(() => {
    const mq = window.matchMedia?.(WIDE)
    const onChange = () => setWide(mq.matches)
    mq?.addEventListener?.('change', onChange)
    return () => mq?.removeEventListener?.('change', onChange)
  }, [])
  return wide
}

export default function FullScreenPlayer({ player, onClose, onQueue }) {
  const t = player.current
  const [lyrics, setLyrics] = useState('')
  const [synced, setSynced] = useState([])
  const [hasSync, setHasSync] = useState(false)
  const [loadingLyrics, setLoadingLyrics] = useState(false)
  const [tab, setTab] = useState('cover') // 'cover' | 'lyrics'
  const wide = useWide() // на большом экране обложка и текст рядом, без вкладок
  const showCover = wide || tab === 'cover'
  const showLyrics = wide || tab === 'lyrics'
  const lyricsBoxRef = useRef(null)
  const activeLineRef = useRef(null)
  const manualUntilRef = useRef(0) // человек листает текст сам — не дёргаем его обратно
  const holdScroll = () => { manualUntilRef.current = Date.now() + 4000 }

  useEffect(() => {
    if (!t?.id) return
    let cancelled = false
    setLoadingLyrics(true)
    setLyrics('')
    setSynced([])
    setHasSync(false)
    manualUntilRef.current = 0
    getTrackLyrics(t.id)
      .then((res) => {
        if (cancelled) return
        setLyrics(res?.text || 'Текст песни недоступен')
        const lines = Array.isArray(res?.synced) ? res.synced : []
        setSynced(lines)
        setHasSync(!!res?.hasSync && lines.length > 0)
      })
      .catch(() => {
        if (cancelled) return
        setLyrics('Не удалось загрузить текст песни')
        setSynced([])
        setHasSync(false)
      })
      .finally(() => { if (!cancelled) setLoadingLyrics(false) })
    return () => { cancelled = true }
  }, [t?.id])

  const activeIndex = (() => {
    if (!hasSync || !synced.length) return -1
    const p = Number(player.progress || 0)
    // small lead so text changes slightly ahead of vocals
    const tsec = p + 0.25
    let lo = 0
    let hi = synced.length - 1
    let ans = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (synced[mid].time <= tsec) { ans = mid; lo = mid + 1 }
      else hi = mid - 1
    }
    return ans
  })()

  useEffect(() => {
    if (!showLyrics || !hasSync) return
    const el = activeLineRef.current
    const box = lyricsBoxRef.current
    if (!box || Date.now() < manualUntilRef.current) return
    if (!el) { box.scrollTo({ top: 0, behavior: 'smooth' }); return }
    // keep active line near middle
    const top = box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - box.clientHeight * 0.35
    box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  }, [activeIndex, showLyrics, wide, hasSync, t?.id])

  // Нет разметки по времени: плавно листаем обычный текст по ходу песни.
  useEffect(() => {
    const box = lyricsBoxRef.current
    if (!showLyrics || hasSync || loadingLyrics || !box || !player.duration) return
    if (Date.now() < manualUntilRef.current) return
    const max = box.scrollHeight - box.clientHeight
    if (max <= 0) return
    const part = Math.min(1, Math.max(0, (player.progress / player.duration - 0.08) / 0.84))
    box.scrollTo({ top: max * part, behavior: 'smooth' })
  }, [player.progress, player.duration, showLyrics, hasSync, loadingLyrics])

  if (!t) return null

  const isLiked = player.isLiked(t.id)
  const cover = t.coverBig || t.cover || coverUrl(t.coverUri, 600)

  return (
    <div className="fs-player-overlay">
      <div className="fs-backdrop" style={{ backgroundImage: `url(${cover})` }} />
      <div className="fs-content">
        <div className="fs-header">
          {wide ? <span /> : <div className="fs-tabs">
            <button className={`fs-tab ${tab==='cover'?'is-active':''}`} onClick={()=>setTab('cover')}>Обложка</button>
            <button className={`fs-tab ${tab==='lyrics'?'is-active':''}`} onClick={()=>setTab('lyrics')}>
              <Mic size={16} /> Текст песни
            </button>
          </div>}
          <div className="fs-actions">
            <button className="fs-close" onClick={onQueue} title="Очередь">
              <ListMusic size={20} />
            </button>
            <button className="fs-close" onClick={onClose} title="Закрыть">
              <X size={24} />
            </button>
          </div>
        </div>

        <div className={`fs-body ${wide ? 'is-split' : ''}`}>
          {showCover && (
            <div className="fs-cover-pane">
              <div className="fs-cover-art">
                <img src={cover} alt={t.title} />
              </div>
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
          )}
          {showLyrics && (
            <div className="fs-lyrics-pane">
              <div className="fs-lyrics-title">{t.title} — {t.artistText}</div>
              <div className="fs-lyrics-box" ref={lyricsBoxRef} onWheel={holdScroll} onTouchMove={holdScroll} onPointerDown={holdScroll}>
                {loadingLyrics ? (
                  <div className="spinner" style={{margin:'40px auto'}} />
                ) : hasSync ? (
                  <div className="fs-lyrics-synced">
                    {synced.map((line, i) => {
                      const active = i === activeIndex
                      return (
                        <div
                          key={`${i}-${line.time}`}
                          ref={active ? activeLineRef : null}
                          className={`fs-lyric-line ${active ? 'is-active' : ''} ${i < activeIndex ? 'is-past' : ''}`}
                          onClick={() => { manualUntilRef.current = 0; player.seek(line.time) }}
                        >
                          {line.text || '♪'}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <pre className="fs-lyrics-text">{lyrics}</pre>
                )}
              </div>
              {!loadingLyrics && !hasSync && lyrics && !lyrics.toLowerCase().includes('недоступ') && !lyrics.toLowerCase().includes('не удалось') && !lyrics.toLowerCase().includes('нужно войти') && (
                <div className="fs-lyrics-note">Для этой песни Яндекс не даёт разметку по времени, поэтому текст прокручивается примерно.</div>
              )}
            </div>
          )}
        </div>

        <div className="fs-footer">
          <div className="fs-fx-row">
            <span style={{fontSize:12, fontWeight:600, color:'var(--muted)'}}>Эффект:</span>
            <div className="fx-switch mobile-fx">
              {player.FX_MODES.map(m => (
                <button key={m.id} className={player.fxMode === m.id ? 'is-active' : ''}
                  onClick={() => player.setFxMode(m.id)}>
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
            <button className={`icon-btn ${player.shuffle?'is-on':''}`} onClick={() => player.setShuffle(v=>!v)}>
              <Shuffle size={20} />
            </button>
            <button className="icon-btn" onClick={player.prev} disabled={!t}>
              <SkipBack size={26} fill="currentColor" />
            </button>
            <button className="play-main fs-play" onClick={player.togglePlay}>
              {player.isBuffering ? <LoaderCircle size={28} className="spin" /> : (player.isPlaying ? <Pause size={28} fill="currentColor" /> : <Play size={28} fill="currentColor" style={{marginLeft:2}} />)}
            </button>
            <button className="icon-btn" onClick={player.next} disabled={!t}>
              <SkipForward size={26} fill="currentColor" />
            </button>
            <button className={`icon-btn ${player.repeat?'is-on':''}`} onClick={() => player.setRepeat(v=>!v)}>
              <Repeat1 size={20} />
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
