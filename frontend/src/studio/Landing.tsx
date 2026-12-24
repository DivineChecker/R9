import { ArrowUp, Globe, MonitorCheck, MoonStar } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { RevMark } from '../components/common'

export const DRAFT = 'rev9-draft'

export function Landing() {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const begin = () => { sessionStorage.setItem(DRAFT, text); navigate('/sign-up') }
  return <div className="home-shell st-landing">
    <header className="st-top">
      <span className="st-brand"><RevMark /> Rev9 Studio</span>
      <Link className="secondary-button" to="/sign-in" data-testid="landing-sign-in-link">Sign in</Link>
    </header>
    <main>
      <h1>Describe an app.<br />Come back when it works.</h1>
      <p className="st-lede">An agent plans it, builds it on its own computer, clicks through it in a real browser and fixes what breaks.</p>
      <form className="chat-box" onSubmit={event => { event.preventDefault(); begin() }}>
        <textarea aria-label="Describe your app" data-testid="landing-prompt-input" value={text} onChange={event => setText(event.target.value)} placeholder="A booking page for my barber shop, with a calendar I can manage" />
        <div className="chat-controls"><span className="st-hint">Works with your own AI key</span>
          <button className="chat-submit" aria-label="Start building" data-testid="landing-start-button" disabled={!text.trim()}><ArrowUp size={20} /></button></div>
      </form>
      <ul className="st-points">
        <li><MoonStar size={18} /><div><b>Close the tab</b>The build carries on and waits for you.</div></li>
        <li><MonitorCheck size={18} /><div><b>See the proof</b>Every finished build has passed browser tests, with screenshots.</div></li>
        <li><Globe size={18} /><div><b>Put it online</b>Publish to a link, update it, or go back a version.</div></li>
      </ul>
    </main>
  </div>
}
