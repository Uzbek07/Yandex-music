import React, { useEffect } from 'react'
import { X, Music2 } from 'lucide-react'

const MAX_ROWS = 100

function TrackInfo({ track }) {
  return (
    <>
      <div className="track-cover">{track.cover ? <img src={track.cover} alt="" loading="lazy" /> : <Music2 size={18} />}</div>
      <div className="track-meta">
        <div className="track-title">{track.title}</div>
        <div className="track-artist">{track.artistText}</div>
      </div>
    </>
  )
}

export default function QueuePanel({ player, onClose }) {
  const { queue, index, current, waveActive, shuffle, playFromQueue, removeFromQueue, clearUpcoming } = player
  const upcoming = queue.slice(index + 1)

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  return (
    <div className="queue-shade" onClick={onClose}>
      <div className="queue-panel" role="dialog" aria-label="Очередь" onClick={(e) => e.stopPropagation()}>
        <div className="queue-head">
          <h2>Очередь</h2>
          {/* Волна пополняется сама, очищать её нет смысла */}
          {!waveActive && upcoming.length > 0 && <button className="queue-clear" onClick={clearUpcoming}>Очистить</button>}
          <button className="icon-btn" onClick={onClose} aria-label="Закрыть очередь"><X size={20} /></button>
        </div>
        <div className="queue-list">
          <div className="queue-label">Сейчас играет</div>
          <div className="queue-row is-current"><div className="queue-track"><TrackInfo track={current} /></div></div>

          <div className="queue-label">Дальше{upcoming.length ? ` · ${upcoming.length}` : ''}{shuffle ? ' · вперемешку' : ''}</div>
          {upcoming.slice(0, MAX_ROWS).map((t, k) => {
            const pos = index + 1 + k
            return (
              <div className="queue-row" key={`${t.id}-${pos}`}>
                <button className="queue-track" onClick={() => playFromQueue(pos)}><TrackInfo track={t} /></button>
                <button className="icon-btn" onClick={() => removeFromQueue(pos)} aria-label={`Убрать из очереди: ${t.title}`} title="Убрать из очереди"><X size={16} /></button>
              </div>
            )
          })}
          {upcoming.length > MAX_ROWS && <div className="queue-note">И ещё {upcoming.length - MAX_ROWS}.</div>}
          {!upcoming.length && <div className="queue-note">{waveActive ? 'Подбираю следующие песни…' : 'Больше песен нет. Включите альбом, плейлист или «Мою волну».'}</div>}
        </div>
      </div>
    </div>
  )
}
