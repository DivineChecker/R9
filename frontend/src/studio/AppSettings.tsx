import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Modal } from '../components/common'
import { emptyWorkspace } from '../store/projectTypes'
import type { FilesMap } from '../store/types'
import { changeProject } from '../store/workspaceStorage'
import { useAction, useApi, useSession } from './api'
import type { ProjectContext } from './ProjectPage'

export function AppSettings({ state, reload }: ProjectContext) {
  const api = useApi()
  const navigate = useNavigate()
  const { notify } = useSession()
  const { busy, act } = useAction()
  const { project } = state
  const base = '/projects/' + project.id
  const [name, setName] = useState(project.name)
  const [secret, setSecret] = useState({ name: '', value: '' })
  const [git, setGit] = useState({ repo: '', branch: 'rev9', token: '' })
  const [pushed, setPushed] = useState('')
  const [removing, setRemoving] = useState(false)
  return <div className="st-panel">
    <section><h2>Name</h2><form className="st-row" onSubmit={event => { event.preventDefault(); void act('name', async () => { await api.send('PATCH', base, { name }); await reload(); notify('Name saved') }) }}>
      <input aria-label="Project name" data-testid="project-name-input" value={name} maxLength={80} onChange={event => setName(event.target.value)} /><button className="secondary-button" data-testid="rename-project-button" disabled={!name.trim() || !!busy}>Save</button></form></section>
    <section><h2>Private settings</h2><p>API keys and passwords your app needs. They are encrypted, given only to your running app, and never shown again. Restart or update the app after a change.</p>
      {project.secret_names.map(n => <div className="st-row st-line" key={n}><code>{n}</code><button className="secondary-button" data-testid={'delete-secret-' + n} disabled={!!busy} onClick={() => void act('secret', async () => { await api.send('DELETE', `${base}/secrets/${n}`); await reload() })}>Remove</button></div>)}
      <form className="st-grid" onSubmit={event => { event.preventDefault(); void act('secret', async () => { await api.send('PUT', base + '/secrets', secret); setSecret({ name: '', value: '' }); await reload() }) }}>
        <label className="form-label">Name<input data-testid="secret-name-input" placeholder="WEATHER_API_KEY" value={secret.name} onChange={event => setSecret({ ...secret, name: event.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, '_') })} /></label>
        <label className="form-label">Value<input type="password" autoComplete="off" data-testid="secret-value-input" value={secret.value} onChange={event => setSecret({ ...secret, value: event.target.value })} /></label>
        <button className="secondary-button" data-testid="save-secret-button" disabled={!!busy || !/^[A-Z][A-Z0-9_]+$/.test(secret.name) || !secret.value}>Add setting</button></form></section>
    <section><h2>Take the code with you</h2>
      <p>Edit it here by hand or with Code mode. This makes a separate copy in your browser; the job keeps its own.</p>
      <button className="secondary-button" data-testid="open-in-editor-button" disabled={!!busy} onClick={() => void act('copy', async () => {
        const { files } = await api.get<{ files: FilesMap }>(base + '/code/export')
        const paths = Object.keys(files)
        const folders = [...new Set(paths.flatMap(p => p.split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'))))]
        await changeProject({ kind: 'create', name: project.name.slice(0, 60), workspace: { ...emptyWorkspace, files, folders, active: paths[0] ?? '' } })
        navigate('/')
      })}>Copy to my workspace</button>
      <button className="secondary-button" data-testid="download-code-button" disabled={!!busy} onClick={() => void act('zip', async () => { const url = URL.createObjectURL(await api.blob(base + '/download')); const a = document.createElement('a'); a.href = url; a.download = project.name + '.zip'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 10000) })}>Download ZIP</button>
      <h3>Push to GitHub</h3><p>Sends the latest version to a branch of an existing repository. The token is used once and not saved.</p>
      <form className="st-grid" onSubmit={event => { event.preventDefault(); void act('git', async () => { setPushed((await api.send<{ url: string }>('POST', base + '/github', git)).url); setGit({ ...git, token: '' }) }) }}>
        <label className="form-label">Repository<input data-testid="github-repo-input" placeholder="owner/name" value={git.repo} onChange={event => setGit({ ...git, repo: event.target.value.trim() })} /></label>
        <label className="form-label">Branch<input data-testid="github-branch-input" value={git.branch} onChange={event => setGit({ ...git, branch: event.target.value.trim() })} /></label>
        <label className="form-label">Access token<input type="password" autoComplete="off" data-testid="github-token-input" value={git.token} onChange={event => setGit({ ...git, token: event.target.value.trim() })} /></label>
        <button className="secondary-button" data-testid="github-push-button" disabled={!!busy || !git.repo || !git.token}>{busy === 'git' ? 'Pushing' : 'Push'}</button></form>
      {pushed && <p><a href={pushed} target="_blank" rel="noreferrer">See it on GitHub</a></p>}</section>
    <section><h2>Delete project</h2><button className="secondary-button danger-text" data-testid="delete-project-button" onClick={() => setRemoving(true)}>Delete this project</button></section>
    {removing && <Modal title={`Delete ${project.name}?`} close={() => setRemoving(false)}><p className="modal-copy">This removes the project, its versions and its published app with all saved data.</p>
      <div className="modal-actions"><button className="secondary-button" onClick={() => setRemoving(false)}>Cancel</button><button className="primary-button danger-button" data-testid="confirm-delete-project-button" disabled={!!busy} onClick={() => void act('delete', async () => { await api.send('DELETE', base); navigate('/') })}>Delete</button></div></Modal>}
  </div>
}
