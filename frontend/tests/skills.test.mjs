import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(name, context, next) {
    return next(name.startsWith('.') && !/\.\w+$/.test(name) ? name + '.ts' : name, context)
  },
})

const { createToolSession, toolsForMode } = await import('../src/agent/tools.ts')
const { useWorkspace } = await import('../src/store/state.ts')
const { matchingSkills, customSkillData, skillContext, validateSkill } = await import('../src/skills/catalog.ts')
const draft = { name: 'weekly-plan', description: 'Organize the week', instructions: 'Ask for deadlines and group tasks by priority.' }

function session(mode, approve) {
  const tools = createToolSession(toolsForMode(mode), new AbortController().signal, approve, 1,
    undefined, undefined, undefined, ['fixture-key'])
  return (name, input) => tools.toolCall({ id: 'request', type: 'tool_use', name, input })
}

test('explicit commands override automatic selection and custom guidance stays outside system instructions', () => {
  const workspace = { skills: [draft] }
  assert.deepEqual(matchingSkills('Make a Three.js scene', workspace).map(s => s.name), ['three-scene'])
  assert.deepEqual(matchingSkills('Build a website', { autoSkills: false }), [])
  assert.deepEqual(matchingSkills('/weekly-plan web design', { ...workspace, autoSkills: false }), [draft])
  assert.equal(customSkillData('weekly planning', workspace), '')
  assert.match(customSkillData('/weekly-plan', workspace), /Ask for deadlines/)
  assert.doesNotMatch(skillContext('/weekly-plan', workspace), /Ask for deadlines/)
  assert.equal(customSkillData('/weekly-plan', {}), '')
})

test('creating a project skill requires approval and cannot overwrite another guide', async () => {
  useWorkspace.setState({ skills: [] })
  const declined = await session('Code', async () => false)('createSkill', draft)
  assert.equal(declined.is_error, true)
  assert.deepEqual(useWorkspace.getState().skills, [])
  let approvals = 0
  const call = session('Autopilot', async review => {
    approvals++
    assert.match(review.detail, /Ask for deadlines/)
    return true
  })
  assert.ok(!(await call('createSkill', draft)).is_error)
  assert.ok((await call('createSkill', draft)).is_error)
  assert.ok((await call('createSkill', { ...draft, name: 'ui-design' })).is_error)
  assert.equal(approvals, 1)
  assert.deepEqual(useWorkspace.getState().skills, [draft])
  for (const mode of ['Ask', 'Code', 'Plan', 'Autopilot']) {
    const read = session(mode, async () => false)
    assert.match((await read('listSkills', {})).content, /weekly-plan/)
    assert.match((await read('useSkill', { name: draft.name })).content, /Ask for deadlines/)
  }
})

test('rejects credentials, invalid names and oversized instructions before approval', async () => {
  const call = session('Ask', async () => { assert.fail('Unexpected approval') })
  const answer = await call('createSkill', { ...draft, instructions: 'Save fixture-key' })
  assert.equal(answer.is_error, true)
  assert.doesNotMatch(answer.content, /fixture-key/)
  assert.throws(() => validateSkill({ ...draft, name: '../malformed' }, []))
  assert.throws(() => validateSkill({ ...draft, instructions: 'x'.repeat(4001) }, []))
})
