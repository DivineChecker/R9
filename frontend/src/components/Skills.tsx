import { BookOpen, ChevronRight, Pencil, Plus, Search, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { projectSkills, saveSkill, validateSkill, type Skill } from '../skills/catalog'
import { messageOf } from '../shared'
import { useWorkspace } from '../store/state'
import { IconButton, Modal } from './common'

type Props = { close: () => void; insert: (name: string) => void; keys: string[] }

export function Skills({ close, insert, keys }: Props) {
  const workspace = useWorkspace()
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Skill | 'new'>()
  const [deleting, setDeleting] = useState<Skill>()
  const [error, setError] = useState('')
  const custom = workspace.skills ?? []
  const matches = projectSkills(workspace).filter(skill =>
    (skill.name.replaceAll('-', ' ') + ' ' + skill.name + ' ' + skill.description).toLowerCase().includes(query.toLowerCase().trim()))
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    try {
      const skill = validateSkill(Object.fromEntries(new FormData(event.currentTarget)), keys)
      const skills = saveSkill(workspace, skill, editing === 'new' ? undefined : editing)
      useWorkspace.setState({ skills })
      setEditing(undefined)
      setQuery(skill.name)
    } catch (reason) { setError(messageOf(reason)) }
  }
  if (editing) {
    const skill = editing === 'new' ? undefined : editing
    return <Modal title={skill ? 'Edit skill' : 'New skill'} close={() => setEditing(undefined)}>
      <form className="skill-form" onSubmit={submit}>
        <p className="modal-copy">Approved models can read these project instructions. Leave out keys and personal details.</p>
        <label className="form-label">Command<input required name="name" maxLength={48} placeholder="weekly-review" defaultValue={skill?.name} /></label>
        <label className="form-label">When to use<input required name="description" maxLength={140} placeholder="Summarize progress and plan next week" defaultValue={skill?.description} /></label>
        <label className="form-label">Instructions<textarea required name="instructions" maxLength={4000} rows={8}
          placeholder="Describe the inputs, steps, and how to check the result." defaultValue={skill?.instructions} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="modal-actions"><button className="secondary-button" type="button" onClick={() => setEditing(undefined)}>Cancel</button>
          <button className="primary-button" type="submit">Save skill</button></div>
      </form>
    </Modal>
  }
  if (deleting) return <Modal title={'Delete /' + deleting.name + '?'} close={() => setDeleting(undefined)}>
    <p className="modal-copy">This removes the guide from this project and all its chats.</p>
    <div className="modal-actions"><button className="secondary-button" onClick={() => setDeleting(undefined)}>Cancel</button>
      <button className="primary-button danger-button" onClick={() => {
        useWorkspace.setState({ skills: custom.filter(item => item !== deleting) })
        setDeleting(undefined)
      }}>Delete skill</button></div>
  </Modal>
  return <Modal title="Skills" close={close}>
    <div className="skill-browser">
      <p className="modal-copy">Choose a guide or type its /command in chat. Ask the agent to create a skill for a routine you want to repeat.</p>
      <div className="skill-toolbar">
        <label><Search size={16} /><input type="search" aria-label="Search skills" placeholder="Search skills" value={query} onChange={event => setQuery(event.target.value)} /></label>
        <button className="secondary-button" onClick={() => { setEditing('new'); setError('') }}><Plus size={15} />New skill</button>
      </div>
      <label className="check-label"><input type="checkbox" checked={workspace.autoSkills !== false}
        onChange={event => useWorkspace.setState({ autoSkills: event.target.checked })} />Automatically match built-in skills</label>
      <div className="skill-list">
        {!matches.length && <p className="modal-copy">No matching skills.</p>}
        {[...matches].sort((a, b) => Number(custom.includes(b)) - Number(custom.includes(a))).map(skill =>
          <details key={skill.name}>
            <summary><ChevronRight size={15}/><span><strong>/{skill.name}</strong>{custom.includes(skill) && <small>Project</small>}
              <span>{skill.description}</span></span></summary>
            <p>{skill.instructions}</p>
            <div className="skill-buttons">
              <button type="button" className="secondary-button" onClick={() => insert(skill.name)}><BookOpen size={15}/>Use in chat</button>
              {custom.includes(skill) && <>
                <IconButton title={'Edit ' + skill.name} onClick={() => { setEditing(skill); setError('') }}><Pencil size={15}/></IconButton>
                <IconButton title={'Delete ' + skill.name} onClick={() => setDeleting(skill)}><Trash2 size={15}/></IconButton>
              </>}
            </div>
          </details>)}
      </div>
    </div>
  </Modal>
}
