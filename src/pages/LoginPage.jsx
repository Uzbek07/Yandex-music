import React, { useEffect, useState } from 'react'
import { LogIn, LoaderCircle, ShieldCheck } from 'lucide-react'
import { useAuth } from '../store.jsx'

export default function LoginPage() {
  const { refresh } = useAuth()
  const [err, setErr] = useState('')
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const e = params.get('auth_error')
    if (e) {
      const map = {
        access_denied: 'Вход отменён. Попробуйте ещё раз.',
        state_mismatch: 'Не удалось подтвердить вход. Попробуйте ещё раз.',
        invalid_grant: 'Код входа устарел. Попробуйте ещё раз.',
      }
      setErr(map[e] || `Не удалось войти: ${e}`)
      // clean URL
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

  const login = () => {
    setErr('')
    window.location.href = '/api/auth/yandex/start'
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
          ) : (
            <>
              <p style={{color:'var(--text-2)', fontSize:14, lineHeight:1.6, marginBottom:10}}>
                Один клик — откроется Яндекс, подтвердите вход и вы сразу вернётесь в приложение.
              </p>
              {err && <div className="login-error" style={{textAlign:'left'}}>{err}</div>}
              <button className="btn btn-primary btn-wide" onClick={login}>
                <LogIn size={18} />
                Войти через Яндекс
              </button>
              <div style={{marginTop:12, color:'var(--muted)', fontSize:12, lineHeight:1.6, display:'flex', gap:8, alignItems:'flex-start', justifyContent:'center'}}>
                <ShieldCheck size={16} style={{flex:'0 0 auto', marginTop:2}} />
                <span>Вход проходит на Яндексе. Приложение запоминает ваш аккаунт на этом устройстве.</span>
              </div>
            </>
          )}
        </div>

        <div className="login-note">
          Каждый пользователь входит в свой Яндекс аккаунт. Сессия сохраняется, чтобы не входить снова после перезапуска сервера.
        </div>
      </div>
    </div>
  )
}
