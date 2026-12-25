import React from 'react'
import { Play, Pause, Heart, Music2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { usePlayer } from '../store.jsx'
import { prefetchTrackDirect } from '../api.js'

function fmt(sec) {
  if (!isFinite(sec) || sec < 0) return ''
  const m = Math.floor(sec/60); const s = Math.floor(sec%60)
  return `${m}:${String(s).padStart(2,'0')}`
}

export default function TrackList({ tracks, loading, error, onRetry, empty, queue }) {
  const { current, isPlaying, playTrack, togglePlay, toggleLike, isLiked } = usePlayer()
  const list = queue || tracks || []

  if (loading) return <div className="spinner" />
  if (error) return (
    <div className="empty">
      <h3>Ошибка</h3>
      <p>{error?.message || "Не удалось загрузить данные."}</p>
      {onRetry && <button className="btn btn-ghost" style={{marginTop:16}} onClick={onRetry}>Повторить</button>}
    </div>
  )
  if (!tracks || tracks.length === 0) return empty || <div className="empty"><p>Пока нет треков.</p></div>

  return (
    <table className="track-table">
      <thead>
        <tr>
          <th className="num">#</th>
          <th>Трек</th>
          <th className="hide-narrow">Исполнитель</th>
          <th className="dur">Время</th>
          <th className="actions"></th>
        </tr>
      </thead>
      <tbody>
        {tracks.map((t, i) => {
          const active = String(current?.id) === String(t.id)
          const playing = active && isPlaying
          const liked = isLiked(t.id)
          const warm = () => { if (t?.id) prefetchTrackDirect(t.id) }
          const onPlay = () => { warm(); if (active) togglePlay(); else playTrack(t, list) }
          return (
            <tr
              key={t.id ?? i}
              className={`track-row ${active ? 'is-playing' : ''}`}
              onDoubleClick={onPlay}
              onMouseEnter={warm}
              onPointerDown={warm}
              onTouchStart={warm}
              onFocusCapture={warm}
            >
              <td className="num">
                <span className="idx">{i+1}</span>
                <button className="play-hov icon-btn" onClick={onPlay} onMouseEnter={warm} onFocus={warm} aria-label="Play">
                  {playing ? <Pause size={18} /> : <Play size={18} fill="currentColor" />}
                </button>
              </td>
              <td>
                <div className="track-cell" onClick={onPlay} onMouseEnter={warm} style={{cursor:'pointer'}}>
                  <div className="track-cover">
                    {t.cover ? <img src={t.cover} alt="" loading="lazy" /> : <Music2 size={18} />}
                  </div>
                  <div className="track-meta">
                    <div className="track-title" title={t.title}>{t.title}</div>
                    <div className="track-artist hide-mobile-artist">{t.artistText}</div>
                  </div>
                </div>
              </td>
              <td className="hide-narrow">
                <div className="track-artist">
                  {t.artists?.[0]?.id ? <Link to={`/artist/${t.artists[0].id}`}>{t.artistText}</Link> : t.artistText}
                </div>
              </td>
              <td className="track-dur">{fmt(t.duration)}</td>
              <td>
                <div className="track-actions">
                  <button className={`icon-btn ${liked ? 'is-liked' : ''}`} onClick={() => toggleLike(t)} aria-label="Like" title={liked?"Убрать из любимых":"Мне нравится"}>
                    <Heart size={18} fill={liked ? 'currentColor' : 'none'} />
                  </button>
                </div>
              </td>
            </tr>
          )
        })}
      </tbody>
    </table>
  )
}
