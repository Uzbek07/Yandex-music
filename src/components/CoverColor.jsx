import { useEffect } from 'react'
import { usePlayer } from '../store.jsx'
import { coverUrl } from '../api.js'
import { applyColor, colorOfCover } from '../coverColor.js'

// Перекрашивает сайт под обложку играющей песни. Не вышло прочитать обложку — остаётся прошлый цвет.
export default function CoverColor() {
  const { current } = usePlayer()
  const url = current ? (coverUrl(current.coverUri, 100) || current.cover) : ''
  useEffect(() => {
    if (!url) return
    let cancelled = false
    colorOfCover(url).then(c => { if (!cancelled) applyColor(c) }).catch(() => {})
    return () => { cancelled = true }
  }, [url])
  return null
}
