import { Show, SignIn, SignUp } from '@clerk/react'
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { Link, Navigate, Outlet, Route, Routes } from 'react-router-dom'
import { RevMark } from '../components/common'
import { messageOf, SessionContext, useApi, useTabKeys, type Me } from './api'
import { Gate } from './Gate'
import { Home } from './Home'
import { Landing } from './Landing'
import { Owner } from './Owner'
import { ProjectPage } from './ProjectPage'
import { PrivateReplay, PublicReplay } from './ReplayPages'
import { Settings } from './Settings'

const Classic = lazy(() => import('./Classic'))

function SessionLayout() {
  const api = useApi()
  const [me, setMe] = useState<Me | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const timer = useRef(0)
  const refresh = useCallback(async () => {
    try { setMe(await api.get<Me>('/me')); setError('') } catch (failure) { setError(messageOf(failure)) }
  }, [api])
  const notify = useCallback((text: string) => {
    setNotice(text)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => setNotice(''), 6000)
  }, [])
  useEffect(() => { void refresh() }, [refresh])
  useTabKeys(api, me?.status === 'active')
  if (!me) return <div className="home-shell st-center" role="status">
    {error ? <><p data-testid="session-error">{error}</p><button className="secondary-button" data-testid="session-retry-button" onClick={() => void refresh()}>Try again</button></> : <span className="st-loading"><RevMark /> Opening your studio</span>}
  </div>
  return <SessionContext value={{ me, refresh, notify }}>
    <div className="home-shell">
      {me.status === 'active' ? <Outlet /> : <Gate />}
      {notice && <button className="toast st-toast" role="alert" data-testid="toast-message" onClick={() => setNotice('')}>{notice}</button>}
    </div>
  </SessionContext>
}

const AuthPage = ({ children }: { children: React.ReactNode }) => <div className="home-shell st-auth">
  <Link to="/" className="st-brand" data-testid="auth-home-link"><RevMark /> Rev9 Studio</Link>
  <div className="st-auth-card">{children}</div>
</div>

export function StudioRoutes() {
  return <Routes>
    <Route path="/sign-in/*" element={<AuthPage><SignIn routing="path" path="/sign-in" signUpUrl="/sign-up" withSignUp /></AuthPage>} />
    <Route path="/sign-up/*" element={<AuthPage><SignUp routing="path" path="/sign-up" signInUrl="/sign-in" /></AuthPage>} />
    <Route path="/replay/:slug" element={<PublicReplay />} />
    <Route element={<><Show when="signed-in"><SessionLayout /></Show><Show when="signed-out"><SignedOut /></Show></>}>
      <Route path="/" element={<Home />} />
      <Route path="/p/:id" element={<ProjectPage />} />
      <Route path="/p/:id/replay/:runId" element={<PrivateReplay />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/owner" element={<Owner />} />
      <Route path="/classic" element={<Suspense fallback={<p className="st-center">Opening the classic workspace</p>}><Classic /></Suspense>} />
    </Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>
}

function SignedOut() {
  return location.pathname === '/' ? <Landing /> : <Navigate to="/sign-in" replace />
}
