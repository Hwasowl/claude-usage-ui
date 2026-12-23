import { expect, mock, test } from 'claude-code/testing'

const BAND = { plugin: 'usage-band', component: 'AbovePrompt', surface: 'desktop', props: { hasSurvey: false, isCollapsed: false } } as const
const USAGE = { startedAt: 0, context: { window: 200000, tokens: 1000, percent: 0.5 }, rateLimits: [], cost: 0 }

const engine = (on: any) => {
  mock.store(on)
  const clock = mock.clock(on)
  const runs: string[] = []
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.usage', () => ({ value: USAGE }))
  on('agent.list', () => ({ value: [] }))
  on('session.id', () => ({ value: 's1' }))
  const toasts: string[] = []
  on('ui.toast', (_: any, e: any) => (toasts.push(e.text), { value: undefined }))
  on('command.run', (_: any, e: any) => {
    runs.push(e.command)
    return { text: '' }
  })
  return { clock, runs, toasts }
}

test('응답 중에 누른 세션 압축은 응답이 끝난 뒤 실행되고, 다시 누르면 취소됨', async ($, on) => {
  const { clock, runs, toasts } = engine(on)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }))

  await $.turn.start({ text: 'hi', turnId: 't1' })
  const ui = await $.ui.mount(BAND as any)
  await ui.press({ key: 'compact' })
  await clock.settle()
  expect((await ui.find({ key: 'compact' }))?.props?.label).toBe('압축 대기 중')
  expect(runs).toEqual([])
  // 누를 때 팝업은 띄우지 않음(버튼 글자로만 알림)
  expect(toasts).toEqual([])

  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't1', reason: 'answer' } as any)
  await clock.advance(10)
  expect(runs).toEqual(['compact'])

  // 다음 응답 중 두 번 누르면 대기가 풀려 아무것도 실행 안 됨
  await $.turn.start({ text: 'hi', turnId: 't2' })
  await ui.press({ key: 'compact' })
  await ui.press({ key: 'compact' })
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't2', reason: 'answer' } as any)
  await clock.advance(10)
  expect(runs).toEqual(['compact'])
  await ui.unmount()
})

test('백그라운드 서브에이전트 줄에 실행 시간이 나옴', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on)
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.usage', () => ({ value: USAGE }))
  on('session.id', () => ({ value: 's1' }))
  on('agent.list', () => ({ value: [{ id: 'a1', description: '조사', type: 'Explore', status: 'running' }] }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))

  await $.turn.start({ text: '', turnId: 'x', agentId: 'a1' })
  await clock.advance(65_000)
  const ui = await $.ui.mount(BAND as any)
  expect((await ui.find({ type: 'Text', text: /^1분 05초$/ }))?.text).toBe('1분 05초')
  await ui.unmount()
})

test('창이 좁아지면 압축 버튼 글자가 줄어듦', async ($, on) => {
  engine(on)
  const label = async (columns: number) => {
    const ui = await $.ui.mount({ ...BAND, viewport: { columns, rows: 30 } } as any)
    const v = (await ui.find({ key: 'compact' }))?.props?.label
    await ui.unmount()
    return v
  }
  expect(await label(130)).toBe('세션 압축')
  expect(await label(90)).toBe('압축')
  expect(await label(60)).toBe('⇩')
})

test('다른 세션이 저장한 5시간/주간 값이 쉬고 있는 세션에도 반영됨', async ($, on) => {
  const clock = mock.clock(on)
  const store = new Map<string, unknown>()
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.usage', () => ({ value: USAGE }))
  on('session.id', () => ({ value: 's1' }))
  on('agent.list', () => ({ value: [] }))
  const seen: number[] = []
  on('state.set', (_: any, e: any, next: any) => {
    if (e.key === 'usage') seen.push(e.value?.rateLimits?.[0]?.percentUsed)
    return next(e)
  })

  await $.command.run({ command: 'cs-on' })
  const ui = await $.ui.mount(BAND as any)
  // 다른 세션이 공유 저장소에 새 값을 씀
  store.set('lastLimits', [{ kind: 'five_hour', percentUsed: 42, resetsAt: '2999-01-01T00:00:00Z' }])
  await clock.advance(10_000)
  // 저장소 읽기는 다시 그리는 계기가 안 되므로, 상태에 들어갔는지로 확인
  expect(seen.at(-1)).toBe(42)
  await ui.unmount()
})

// 공유 저장소를 Map으로 흉내 내고, 배너에 들어간 5시간 값을 기록
const sharedEngine = (on: any) => {
  const clock = mock.clock(on)
  const store = new Map<string, unknown>()
  on('store.get', (_: any, e: any) => ({ value: store.get(e.key) }))
  on('store.set', (_: any, e: any) => (store.set(e.key, e.value), { value: undefined }))
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.usage', () => ({ value: USAGE }))
  on('session.id', () => ({ value: 's1' }))
  on('agent.list', () => ({ value: [] }))
  on('command.run', () => ({ text: '' }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
  return { clock, store }
}
const five = (percentUsed: number, resetsAt: string) => [{ kind: 'five_hour', percentUsed, resetsAt }]
const measure = ($: any, rateLimits: unknown) =>
  $.session.measure({ context: USAGE.context, rateLimits, changed: ['rateLimits'] })

test('계정을 바꿔 리셋 시각이 더 이른 값이 와도 마지막에 받은 값을 씀', async ($, on) => {
  const { store } = sharedEngine(on)
  await measure($, five(70, '2999-01-02T00:00:00Z')) // 이전 계정
  await measure($, five(5, '2999-01-01T00:00:00Z')) // 새 계정: 리셋이 더 이르고 퍼센트도 작음
  expect((store.get('lastLimits') as any)[0].percentUsed).toBe(5)
})

test('/login 하면 이전 계정 5시간/주간 값을 지움', async ($, on) => {
  const { store } = sharedEngine(on)
  const seen: unknown[] = []
  on('state.set', (_: any, e: any, next: any) => {
    if (e.key === 'usage') seen.push(e.value?.rateLimits)
    return next(e)
  })
  await measure($, five(70, '2999-01-02T00:00:00Z'))
  expect((seen.at(-1) as any)[0].percentUsed).toBe(70)
  await $.command.run({ command: 'login', args: '' })
  expect(store.get('lastLimits')).toEqual([])
  expect(seen.at(-1)).toEqual([])
})

test('백그라운드 셸은 완료 알림이 어디로 오든 목록에서 빠지고, 중간 소식에는 남음', async ($, on) => {
  const { clock } = engine(on)
  on('tool.call', (_: any, e: any) => ({ result: { backgroundTaskId: e.command, backgroundEndsWithFinalResponse: e.command === 'b2' || undefined } }) as any)
  on('turn.complete', () => ({ text: '' }))
  const run = (command: string, agentId?: string) => $.tool.call({ tool: 'Bash', command, agentId } as any)
  const append = (text: string, agentId?: string) =>
    ($ as any).session.append({ message: { type: 'user', role: 'user', content: [{ type: 'text', text }] }, door: 'delivery', origin: { kind: 'task-notification' }, uuid: 'u', agentId })
  const ui = await $.ui.mount({ ...BAND, viewport: { columns: 120, rows: 30 } } as any)
  const has = async (id: string) => (await ui.find({ type: 'Text', text: id })) !== undefined

  await run('b1')
  await run('b2', 'a1')
  await clock.settle()
  expect([await has('b1'), await has('b2')]).toEqual([true, true])
  await append('<task-notification><task-id>b1</task-id><summary>입력 대기</summary></task-notification>')
  await clock.settle()
  expect(await has('b1')).toBe(true)
  await append('<task-notification><task-id>b1</task-id><status>completed</status></task-notification>', 'a1')
  // b2는 알림 없이 서브에이전트 턴과 함께 끝남
  await $.turn.complete({ answer: '', durationMs: 1, isAborted: false, turnId: 't', reason: 'answer', agentId: 'a1' } as any)
  await clock.settle()
  expect([await has('b1'), await has('b2')]).toEqual([false, false])
  await ui.unmount()
})

test('턴이 끝난 서브에이전트는 waiting이어도 목록에 안 나옴', async ($, on) => {
  mock.store(on)
  mock.clock(on)
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.usage', () => ({ value: USAGE }))
  on('session.id', () => ({ value: 's1' }))
  on('agent.list', () => ({
    value: [
      { id: 'a1', description: '끝난 것', type: 'Explore', status: 'waiting', taskStatus: 'completed' },
      { id: 'a2', description: '도는 것', type: 'Explore', status: 'running', taskStatus: 'running' },
    ],
  }))
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  await $.turn.start({ text: '', turnId: 'x', agentId: 'a2' })
  const ui = await $.ui.mount(BAND as any)
  expect(await ui.find({ type: 'Text', text: '끝난 것' })).toBe(undefined)
  expect((await ui.find({ type: 'Text', text: '도는 것' }))?.text).toBe('도는 것')
  await ui.unmount()
})

test('자동 압축 직후 줄어든 값을 보여주고, 비용만 바뀐 측정에는 압축 전 값으로 돌아가지 않음', async ($, on) => {
  mock.store(on)
  const clock = mock.clock(on)
  let tokens = 160_000
  let total = 160_000
  on('session.usage', (_: any, e: any) => ({
    value: { ...USAGE, context: { window: 200_000, tokens, breakdown: e.breakdown && { rawMaxTokens: 200_000, totalTokens: total } } },
  }))
  on('command.list', () => ({ value: [{ name: 'cs-on' }, { name: 'cs-off' }] }))
  on('session.id', () => ({ value: 's1' }))
  on('agent.list', () => ({ value: [] }))
  on('session.measure', (_: any, e: any) => ({ changed: e.changed }))
  on('session.compact', () => ({ messages: [{ role: 'user', text: '요약', toolUses: [] }], tokensAfter: 5_000 }) as any)
  const seen: number[] = []
  on('state.set', (_: any, e: any, next: any) => {
    if (e.key === 'usage') seen.push(e.value?.contextTokens)
    return next(e)
  })
  const measure = (changed: string[]) => $.session.measure({ context: { window: 200_000, tokens }, rateLimits: [], changed } as any)

  await measure(['context'])
  expect(seen.at(-1)).toBe(160_000)
  await ($ as any).session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'hi', toolUses: [] }] })
  total = 60_000 // 훅이 끝난 뒤에야 압축된 대화가 들어감
  await clock.advance(400)
  expect(seen.at(-1)).toBe(60_000)
  await measure(['cost'])
  expect(seen.at(-1)).toBe(60_000)
  tokens = 63_000
  await measure(['context'])
  expect(seen.at(-1)).toBe(63_000)
})
