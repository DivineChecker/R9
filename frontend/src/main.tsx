import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import ClerkAuthProvider from './components/auth/ClerkAuthProvider'
import { StudioRoutes } from './studio/Routes'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import '@fontsource/jetbrains-mono/latin-700.css'
import './style.css'
import './studio/studio.css'

createRoot(document.getElementById('root')!).render(<BrowserRouter><ClerkAuthProvider><StudioRoutes /></ClerkAuthProvider></BrowserRouter>)
