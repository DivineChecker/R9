import { GitPullRequest, Upload } from 'lucide-react'
import { type FormEvent, useState } from 'react'
import { verifyPush } from '../github/verify'
import { fineGrainedToken, githubApi } from '../github/api'
import { openReviewedPullRequest, preparePush, pushReviewed, type PushedBranch, type PushReview } from '../github/push'
import type { GitHubSource } from '../github/repository'
import { useEditor } from '../store/editor'
import { useWorkspace } from '../store/state'
import { assertWorkspaceCurrent } from '../store/workspaceStorage'
import { dirtyTab } from '../workspace/editor'
import { redactKnownCredentials } from '../workspace/exports'
import { LineDiff } from './Checkpoints'
import { GitHubTokenField, SkippedGitHubFiles, useGitHubOperation } from './GitHubFields'
import { Modal } from './common'

export function GitHubPushDialog({ source, close, keys, busy }: {
  source: GitHubSource; close: () => void; keys: string[]; busy: boolean
}) {
  const [checks, setChecks] = useState<number | null>(null)
  const [branch, setBranch] = useState('')
  const [message, setMessage] = useState('')
  const [secret, setSecret] = useState('')
  const [review, setReview] = useState<PushReview | null>(null)
  const [path, setPath] = useState('')
  const [pushed, setPushed] = useState<PushedBranch | null>(null)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prNumber, setPrNumber] = useState<number | null>(null)
  const operation = useGitHubOperation()
  const files = useWorkspace(state => state.files)
  const dirty = useEditor(state => state.tabs.some(dirtyTab))
  const stale = review && review.files !== files
  const credentials = [...keys, secret.trim()]
  const activeFile = review?.changes.find(change => change.path === path)
  const link = 'https://github.com/' + encodeURIComponent(source.owner) + '/' + encodeURIComponent(source.repo)

  function prepare(event: FormEvent) {
    event.preventDefault()
    if (busy) return
    void operation.run(async signal => {
      const snapshot = useWorkspace.getState().files
      const token = fineGrainedToken(secret)
      await assertWorkspaceCurrent()
      const plan = await preparePush(githubApi(source, token, signal), source, snapshot, branch, message, credentials)
      signal.throwIfAborted()
      setChecks(null)
      setReview(plan)
      setPath(plan.changes[0]?.path ?? '')
    })
  }

  function publish() {
    if (checks === null || !review || stale || !review.changes.length || busy) return
    void operation.run(async signal => {
      await assertWorkspaceCurrent()
      if (useWorkspace.getState().files !== review.files || useWorkspace.getState().github !== source)
        throw new Error('The workspace changed. Review the latest diff before pushing.')
      const result = await pushReviewed(githubApi(source, secret, signal), review)
      setPushed(result)
      setPrTitle(review.message.split(/\r?\n/)[0].slice(0, 240))
    })
  }

  function pullRequest(event: FormEvent) {
    event.preventDefault()
    if (!pushed || prNumber) return
    void operation.run(async signal => {
      const number = await openReviewedPullRequest(githubApi(source, secret, signal), source, pushed, prTitle, prBody, credentials)
      setPrNumber(number)
    })
  }

  return <Modal title={pushed ? 'Branch pushed to GitHub' : review ? 'Review changes before pushing' : 'Push to GitHub'}
    close={() => { if (!operation.running) close() }}>
    <div className="github-flow">
      <p className="modal-copy"><bdi>{source.owner}/{source.repo}</bdi> · Base <bdi>{source.branch}</bdi> · {source.commit.slice(0, 8)}</p>
      {operation.error && <p className="cp-warning" role="alert">{operation.error}</p>}
      {operation.running && <p className="modal-copy" role="status">{pushed ? 'Opening pull request…' : review ? 'Creating the reviewed branch…' : 'Checking the repository and preparing the diff…'}</p>}
      {pushed ? <>
        <p className="modal-copy"><a href={link + '/tree/' + pushed.branch.split('/').map(encodeURIComponent).join('/')}
          target="_blank" rel="noreferrer">View <bdi>{pushed.branch}</bdi> on GitHub</a> · {pushed.commit.slice(0, 8)}</p>
        {prNumber ? <p className="modal-copy"><a href={link + '/pull/' + prNumber} target="_blank" rel="noreferrer">Open pull request #{prNumber} on GitHub</a></p> :
          <form onSubmit={pullRequest}>
            <label className="form-label">Pull request title<input required maxLength={240} value={prTitle}
              onChange={event => setPrTitle(event.target.value)} disabled={operation.running} /></label>
            <label className="form-label">Description<textarea className="github-textarea" maxLength={20000} value={prBody}
              onChange={event => setPrBody(event.target.value)} disabled={operation.running} /></label>
            <p className="modal-copy">The pull request targets <bdi>{source.branch}</bdi>.</p>
            <div className="modal-actions">
              <button type="button" className="secondary-button" disabled={operation.running} onClick={close}>Done</button>
              <button type="submit" className="primary-button" disabled={operation.running || !prTitle.trim()}><GitPullRequest size={15} />Open pull request</button>
            </div>
          </form>}
      </> : review ? <>
        <p className="modal-copy">New branch <strong><bdi>{review.branch}</bdi></strong> · {review.changes.length} {review.changes.length === 1 ? 'file' : 'files'} in this commit.</p>
        <pre className="github-commit">{review.message}</pre>
        {stale && <p className="cp-warning" role="alert">Files changed since this diff was prepared. Go back to review again.</p>}
        {review.changes.length ? <>
          <label className="form-label">File diff<select value={path} onChange={event => setPath(event.target.value)}>
            {review.changes.map(change => <option key={change.path} value={change.path}>
              {change.before === null ? 'Added' : change.after === null ? 'Deleted' : 'Changed'} · {change.path}
            </option>)}
          </select></label>
          {activeFile && <LineDiff file={{
            ...activeFile,
            before: activeFile.before === null ? null : redactKnownCredentials(activeFile.before, credentials),
          }} />}
        </> : <p className="modal-copy">No eligible changes to push.</p>}
        {review.changes.length > 0 && <div>
          <button className="secondary-button" type="button" disabled={operation.running || !!stale || busy} onClick={() => {
            setChecks(null)
            void operation.run(async signal => setChecks(await verifyPush(review, signal)))
          }}>Check reviewed files</button>
          <p className="modal-copy" role="status">{checks === null ? 'Run discovered sandbox tests on the reviewed files before pushing.' :
            checks ? checks + ' test files passed on the reviewed snapshot.' : 'No sandbox tests discovered. This push is unverified.'}</p>
        </div>}
        <SkippedGitHubFiles entries={review.excluded} title="Excluded changes" />
        <div className="modal-actions">
          <button type="button" className="secondary-button" disabled={operation.running} onClick={() => { operation.clearError(); setReview(null) }}>Back</button>
          <button type="button" className="primary-button" disabled={checks === null || operation.running || !!stale || busy || !review.changes.length}
            onClick={publish}><Upload size={15} />{checks === 0 ? 'Push without tests' : 'Approve and push'}</button>
        </div>
      </> : <form onSubmit={prepare} autoComplete="off">
        {dirty && <p className="modal-copy">Save editor drafts to include them in the diff.</p>}
        <label className="form-label">New branch<input required maxLength={240} placeholder="rev9/my-changes" value={branch}
          onChange={event => setBranch(event.target.value)} disabled={operation.running} /></label>
        <label className="form-label">Commit message<textarea className="github-textarea" required maxLength={1000} value={message}
          onChange={event => setMessage(event.target.value)} disabled={operation.running} /></label>
        <GitHubTokenField value={secret} onChange={setSecret} disabled={operation.running} purpose="push" />
        <div className="modal-actions">
          <button type="button" className="secondary-button" disabled={operation.running} onClick={close}>Cancel</button>
          <button type="submit" className="primary-button" disabled={operation.running || busy}>Review diff</button>
        </div>
      </form>}
    </div>
  </Modal>
}
