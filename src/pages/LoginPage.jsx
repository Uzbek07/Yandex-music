import React, { useEffect, useState } from 'react'
import { LogIn, LoaderCircle, ShieldCheck, ExternalLink, CheckCircle2 } from 'lucide-react'
import { useAuth } from '../store.jsx'
import { authApi } from '../api.js'

export default function LoginPage() {
  const { refresh } = useAuth()
  const [err, setErr] = useState('')
  const [checking, setChecking] = useState(true)
  const [mode, setMode] = useState('device') // 'oauth' | 'device'
  const [busy, setBusy] = useState(false)

  // device flow fallback (no manual token)
  const [code, setCode] = useState('')
  const [verifyUrl, setVerifyUrl] = useState('https://ya.ru/device')
  const [phase, setPhase] = useState('idle') // idle|starting|waiting|ok

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const e = params.get('auth_error')
    if (e) {
      const map = {
        access_denied: 'Вход отменён. Попробуйте ещё раз.',
        state_mismatch: 'Не удалось подтвердить вход. Попробуйте ещё раз.',
        invalid_grant: 'Код входа устарел. Попробуйте ещё раз.',
        oauth_not_configured: 'Прямой вход по кнопке пока не настроен на сервере. Используйте вход по подтверждению ниже.',
        music_api_denied: 'Ваше OAuth-приложение не имеет доступа к Яндекс.Музыке. Переключились на вход через подтверждение Яндекса (код вводить вручную не нужно).',
      }
      setErr(map[e] || `Не удалось войти: ${decodeURIComponent(e)}`)
      if (params.get('fallback') === 'device') setMode('device')
      try {
        const url = new URL(window.location.href)
        url.searchParams.delete('auth_error')
        window.history.replaceState({}, '', url.pathname + (url.search || ''))
      } catch {}
    }
  }, [])

  useEffect(() => {
    let dead = false
    ;(async () => {
      try {
        const opts = await authApi.options().catch(() => ({ mode: 'device' }))
        if (!dead) setMode(opts?.mode === 'oauth' ? 'oauth' : 'device')
      } catch {}
      try {
        const r = await refresh()
        if (!dead && r?.authorized) {
          window.location.href = '/'
          return
        }
      } finally {
        if (!dead) setChecking(false)
      }
    })()
    return () => { dead = true }
  }, [refresh])

  useEffect(() => {
    if (phase !== 'waiting') return
    let dead = false
    const tick = async () => {
      try {
        const r = await authApi.poll()
        if (dead) return
        if (r?.ok) { setPhase('ok'); await refresh(); window.location.href = '/' }
      } catch (e) {
        if (dead) return
        if (e?.status === 400 && e?.data?.error !== 'No pending auth') {
          setPhase('idle')
          setCode('')
          setErr('Время подтверждения истекло. Нажмите кнопку ещё раз.')
        }
      }
    }
    tick()
    const id = setInterval(tick, 4000)
    return () => { dead = true; clearInterval(id) }
  }, [phase, refresh])

  const startOauth = () => {
    setErr('')
    window.location.href = '/api/auth/yandex/start'
  }

  const startDevice = async () => {
    setErr('')
    setBusy(true)
    setPhase('starting')
    try {
      const r = await authApi.start()
      const baseUrl = r.verification_url || 'https://ya.ru/device'
      const codeVal = r.user_code || ''
      // Prefill code so user usually doesn't need to type it.
      const url = codeVal ? `${baseUrl}?user_code=${encodeURIComponent(codeVal)}` : baseUrl
      setCode(codeVal)
      setVerifyUrl(url)
      setPhase('waiting')
      if (codeVal) {
        try { navigator.clipboard?.writeText(codeVal).catch(() => {}) } catch {}
      }
      const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
      if (isMobile) {
        // On phones window.open after await is often blocked; navigate in the same tab.
        // AuthProvider will finish login automatically once we return from Yandex.
        window.location.href = url
        return
      }
      const win = window.open(url, '_blank', 'noopener')
      if (!win) setErr('Браузер заблокировал новое окно — нажмите кнопку «Открыть вход в Яндексе» ниже.')
    } catch (e) {
      setErr(e?.message || 'Не удалось начать вход')
      setPhase('idle')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="login-screen">
      <div className="login-card">
        <div className="logo" style={{width:84,height:84,borderRadius:22,margin:'0 auto 20px',display:'grid',placeItems:'center',background:'linear-gradient(135deg,#ffcc00,#ff5c00)',color:'#111',fontWeight:900,fontSize:42}}>Я</div>
        <h1>Моя Музыка</h1>
        <p className="lead">
          Войдите через свой Яндекс аккаунт, чтобы слушать свою музыку.
        </p>

        <div className="login-form" style={{textAlign:'center'}}>
          {checking ? (
            <div style={{padding:'16px 0', color:'var(--muted)'}}>
              <LoaderCircle size={24} className="spin" style={{margin:'0 auto 10px', display:'block', color:'var(--accent)'}} />
              Проверяем вход...
            </div>
          ) : mode === 'oauth' ? (
            <>
              <p style={{color:'var(--text-2)', fontSize:14, lineHeight:1.6, marginBottom:10}}>
                Один клик — откроется Яндекс, подтвердите вход и вы сразу вернётесь в приложение.
              </p>
              {err && <div className="login-error" style={{textAlign:'left'}}>{err}</div>}
              <button className="btn btn-primary btn-wide" onClick={startOauth}>
                <LogIn size={18} />
                Войти через Яндекс
              </button>
            </>
          ) : phase === 'waiting' ? (
            <div style={{ padding:'6px 0' }}>
              <LoaderCircle size={28} className="spin" style={{margin:'0 auto 12px', display:'block', color:'var(--accent)'}} />
              <div style={{fontWeight:700, marginBottom:6}}>Подтвердите вход в Яндексе</div>
              <div style={{color:'var(--muted)', fontSize:13, lineHeight:1.6}}>
                Мы открыли страницу входа. Если она не открылась, нажмите кнопку ниже.
              </div>
              <a className="btn btn-primary btn-wide" href={verifyUrl} target="_blank" rel="noreferrer">
                <ExternalLink size={18} /> Открыть вход в Яндексе
              </a>
              {code && (
                <button type="button" className="btn btn-ghost" style={{marginTop:10, fontSize:12, padding:'6px 10px'}}
                  onClick={() => { try { navigator.clipboard?.writeText(code).catch(() => {}) } catch {} }}>
                  Скопировать код ({code})
                </button>
              )}
              <div style={{marginTop:10, color:'var(--muted)', fontSize:12}}>
                После подтверждения вход завершится автоматически.
              </div>
              <button className="btn btn-ghost" style={{marginTop:10}} onClick={()=>{ setPhase('idle'); setCode(''); }}>
                Отмена
              </button>
            </div>
          ) : phase === 'ok' ? (
            <div style={{textAlign:'center', padding:'16px 0', color:'var(--success)'}}>
              <CheckCircle2 size={32} style={{margin:'0 auto 8px', display:'block'}} />
              <div style={{fontWeight:700}}>Готово!</div>
            </div>
          ) : (
            <>
              <p style={{color:'var(--text-2)', fontSize:14, lineHeight:1.6, marginBottom:10}}>
                Нажмите кнопку — откроется Яндекс для подтверждения аккаунта. После подтверждения вход завершится автоматически.
              </p>
              {err && <div className="login-error" style={{textAlign:'left'}}>{err}</div>}
              <button className="btn btn-primary btn-wide" onClick={startDevice} disabled={busy || phase==='starting'}>
                {busy || phase==='starting' ? <LoaderCircle size={18} className="spin" /> : <LogIn size={18} />}
                Войти через Яндекс
              </button>
            </>
          )}

          <div style={{marginTop:12, color:'var(--muted)', fontSize:12, lineHeight:1.6, display:'flex', gap:8, alignItems:'flex-start', justifyContent:'center'}}>
            <ShieldCheck size={16} style={{flex:'0 0 auto', marginTop:2}} />
            <span>Вход выполняется на стороне Яндекса. Сайт запоминает ваш аккаунт на этом устройстве.</span>
          </div>
        </div>

        <div className="login-note">
          Каждый пользователь входит в свой Яндекс аккаунт. Сессия сохраняется, чтобы не входить снова после перезапуска сервера.
        </div>
      </div>
    </div>
  )
}
