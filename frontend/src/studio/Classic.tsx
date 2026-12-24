import { ArrowLeft } from 'lucide-react'
import { Link } from 'react-router-dom'
import { App } from '../components/App'
import { WorkspaceBoot } from '../components/WorkspaceStorage'

export default function Classic() {
  return <div className="st-classic">
    <div className="st-classic-bar"><Link to="/" data-testid="classic-back-link"><ArrowLeft size={14} /> Rev9 Studio</Link><span>Classic workspace. Files here stay in this browser.</span></div>
    <div className="st-classic-body"><WorkspaceBoot><App /></WorkspaceBoot></div>
  </div>
}
