import { Download, Globe, Unplug } from 'lucide-react'
import { useState } from 'react'
import { tabRequest, useAccess, type Tab } from '../access/session'
import { downloadExtension, firefox } from '../access/extension'
import { messageOf } from '../shared'

export function BrowserAccess({ busy }: { busy: boolean }) {
  const tab = useAccess(state => state.tab)
  const [error, setError] = useState('')
  const [waiting, setWaiting] = useState(false)
  async function toggle() {
    setWaiting(true)
    setError('')
    try {
      if (tab) {
        useAccess.setState({ tab: undefined })
        await tabRequest({ action: 'disconnect', id: tab.id })
      } else {
        const epoch = useAccess.getState()
        const { id, origin } = await tabRequest<Tab>({ action: 'status' })
        if (useAccess.getState() !== epoch) return
        if (!id || !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) throw Error('Invalid tab.')
        useAccess.setState({ tab: { id, origin } })
      }
    } catch (e) { setError(messageOf(e)) }
    finally { setWaiting(false) }
  }
  return <section className="access-browser">
    <Globe size={24} />
    <h2>{tab ? 'Shared browser tab' : 'Connect a browser tab'}</h2>
    <p>{tab ? tab.origin : 'Use a website in your own browser with Code or Autopilot. Sign in yourself before sharing.'}</p>
    {!tab && <ol>
      <li>Download and unzip the extension for this Studio address.</li>
      <li>{firefox() ? 'Open about:debugging → This Firefox → Load Temporary Add-on. Select manifest.json and refresh Studio. Repeat after restarting Firefox.' :
        'In Chrome or Brave, open Extensions, turn on Developer mode and choose Load unpacked. Select the extracted folder and refresh Studio.'}</li>
      <li>Open the website and click the Rev9 extension. Return here and attach the tab.</li>
    </ol>}
    <div className="access-buttons">
      {!tab && <button className="secondary-button" onClick={() => {
        try { downloadExtension() } catch (e) { setError(messageOf(e)) }
      }}><Download size={15} />Extension</button>}
      <button className="primary-button" disabled={waiting || (!tab && busy)} onClick={() => void toggle()}>
        {tab && <Unplug size={15} />}{tab ? 'Stop sharing' : 'Attach shared tab'}
      </button>
    </div>
    <p>One site at a time. Sharing expires after 30 minutes. Review page text before sending it to a model and approve each interaction. Keep passwords, payment and security steps manual.</p>
    {error && <p role="alert" className="form-error">{error}</p>}
  </section>
}
