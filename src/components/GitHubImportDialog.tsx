import { type FormEvent, useState } from 'react'
import { githubApi, fineGrainedToken } from '../github/api'
import { importBranch, type GitHubImport } from '../github/import'
import { repositoryOf } from '../github/repository'
import { emptyWorkspace, PROJECT_NAME_LIMIT } from '../store/projectTypes'
import { changeProject } from '../store/workspaceStorage'
import { redactKnownCredentials } from '../workspace/exports'
import { GitHubTokenField, SkippedGitHubFiles, useGitHubOperation } from './GitHubFields'
import { Modal } from './common'

export function GitHubImportDialog({ close, notify, keys }: { close: () => void; notify: (message: string) => void; keys: string[] }) {
  const [repository, setRepository] = useState('')
  const [branch, setBranch] = useState('')
  const [secret, setSecret] = useState('')
  const [review, setReview] = useState<GitHubImport | null>(null)
  const [name, setName] = useState('')
  const [progress, setProgress] = useState('')
  const operation = useGitHubOperation()

  function scan(event: FormEvent) {
    event.preventDefault()
    void operation.run(async signal => {
      setProgress('Reading GitHub repository…')
      const token = fineGrainedToken(secret)
      const credentials = [...keys, token]
      if ([repository, branch].some(value => redactKnownCredentials(value, credentials) !== value))
        throw new Error('Keep credentials out of repository and branch names.')
      const repo = repositoryOf(repository)
      const result = await importBranch(githubApi(repo, token, signal), repo, branch, credentials, signal,
        (done, total) => setProgress('Checking repository files · ' + done + ' of ' + total))
      setName(repo.repo.slice(0, PROJECT_NAME_LIMIT))
      setReview(result)
    })
  }

  function commit(event: FormEvent) {
    event.preventDefault()
    if (!review) return
    void operation.run(async () => {
      setProgress('Saving the new project…')
      if (redactKnownCredentials(name, [...keys, secret.trim()]) !== name) throw new Error('Keep credentials out of the project name.')
      const { source, tree } = review
      await changeProject({ kind: 'create', name, workspace: {
        ...emptyWorkspace, ...tree, active: Object.keys(tree.files)[0] ?? '', github: source,
      } })
      notify('Imported GitHub branch ' + source.branch + '.')
      close()
    })
  }

  return <Modal title={review ? 'Review GitHub import' : 'Import from GitHub'} close={() => { if (!operation.running || !review) close() }}>
    <div className="github-flow">
      {operation.error && <p className="cp-warning" role="alert">{operation.error}</p>}
      {operation.running && <p className="modal-copy" role="status">{progress}</p>}
      {review ? <form onSubmit={commit}>
        <p className="modal-copy"><bdi>{review.source.owner}/{review.source.repo}</bdi> · <bdi>{review.source.branch}</bdi>
          {' '}· {review.source.commit.slice(0, 8)}</p>
        <p className="modal-copy">{Object.keys(review.tree.files).length} text {Object.keys(review.tree.files).length === 1 ? 'file' : 'files'} ready to import into a new project.</p>
        <label className="form-label">Project name<input required maxLength={PROJECT_NAME_LIMIT} value={name}
          onChange={event => setName(event.target.value)} disabled={operation.running} /></label>
        <SkippedGitHubFiles entries={review.skipped} title="Skipped files" />
        <div className="modal-actions">
          <button type="button" className="secondary-button" disabled={operation.running} onClick={() => { operation.clearError(); setReview(null) }}>Back</button>
          <button type="submit" className="primary-button" disabled={operation.running || !name.trim()}>Import project</button>
        </div>
      </form> : <form onSubmit={scan} autoComplete="off">
        <label className="form-label">Repository<input required maxLength={230} placeholder="owner/repo"
          value={repository} onChange={event => setRepository(event.target.value)} disabled={operation.running} /></label>
        <label className="form-label">Branch<input maxLength={240} placeholder="Default branch"
          value={branch} onChange={event => setBranch(event.target.value)} disabled={operation.running} /></label>
        <GitHubTokenField value={secret} onChange={setSecret} disabled={operation.running} purpose="import" />
        <div className="modal-actions">
          <button type="button" className="secondary-button" onClick={close}>Cancel</button>
          <button type="submit" className="primary-button" disabled={operation.running}>Review import</button>
        </div>
      </form>}
    </div>
  </Modal>
}
