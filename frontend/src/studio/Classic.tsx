import { App } from '../components/App'
import { WorkspaceBoot } from '../components/WorkspaceStorage'

/** The one workspace. Other pages render inside it, so a chat keeps running while they are open. */
export default function Classic() {
  return <div className="st-classic"><WorkspaceBoot><App /></WorkspaceBoot></div>
}
