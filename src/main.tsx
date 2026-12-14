import { createRoot } from 'react-dom/client'
import { App } from './components/App'
import { WorkspaceBoot } from './components/WorkspaceStorage'
import '@fontsource/jetbrains-mono/latin-400.css'
import '@fontsource/jetbrains-mono/latin-500.css'
import '@fontsource/jetbrains-mono/latin-600.css'
import '@fontsource/jetbrains-mono/latin-700.css'
import './style.css'

createRoot(document.getElementById('root')!).render(<WorkspaceBoot><App /></WorkspaceBoot>)
