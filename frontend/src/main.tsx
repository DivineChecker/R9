import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import ClerkAuthProvider from './components/auth/ClerkAuthProvider'
import { App } from './components/App'
import { WorkspaceBoot } from './components/WorkspaceStorage'
import { StudioRoutes } from './studio/Routes'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import '@fontsource/jetbrains-mono/latin-700.css'
import './style.css'
import './studio/studio.css'

createRoot(document.getElementById('root')!).render(<BrowserRouter>{import.meta.env.MODE === 'classic'
  ? <WorkspaceBoot><App /></WorkspaceBoot>
  : <ClerkAuthProvider><StudioRoutes /></ClerkAuthProvider>}</BrowserRouter>)
