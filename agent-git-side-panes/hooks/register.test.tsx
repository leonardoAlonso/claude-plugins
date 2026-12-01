import { expect, test } from 'claude-code/testing'
import { buildTree, parsePr, workTree } from './register'

const PANE = (cols: number) =>
  ({
    plugin: 'side-panes',
    component: 'Pane',
    requestId: 'side-panes',
    props: {
      title: 'Agents & Git',
      isFocused: false,
      bodyColumns: cols,
      placement: 'dock',
      scroll: { offset: 0, bodyRows: 40 },
      view: {},
    },
  }) as const

const SURFACES = ['terminal', 'desktop', 'vscode', 'mobile'] as const
const WIDTHS = [40, 24]

const agent = (i: number, over: Record<string, unknown> = {}) => ({
  id: `a${i}`,
  type: 'general-purpose',
  description: `task number ${i}`,
  model: 'sonnet',
  effort: 'high',
  tokens: 50000,
  window: 100000,
  status: 'running',
  startTime: Date.now() - 5000,
  ...over,
})
const file = (i: number, code = 'M') => ({ code, path: `/r/src/f${i}.ts`, add: i, del: 1 })
const mine = (n: number) => Array.from({ length: n }, (_, i) => ({ path: `/r/src/f${i + 1}.ts`, edits: 1, last: i }))
const repo = (branch: string, files: unknown[] = []) => ({ isRepo: true, branch, root: '/r', files })

const seed = (on: any, a: unknown[] | undefined, g: unknown | undefined, f?: unknown[], pr?: unknown) =>
  on('state.get', (_: any, e: any) => {
    const k = e?.key
    if (k === 'agents' && a) return { value: { value: { shape: 'agents-1', value: a }, version: 1 } }
    if (k === 'git' && g) return { value: { value: { shape: 'git-2', value: g }, version: 1 } }
    if (k === 'files' && f) return { value: { value: { shape: 'files-1', value: f }, version: 1 } }
    if (k === 'pr' && pr) return { value: { value: { shape: 'pr-1', value: pr }, version: 1 } }
    return { value: { value: undefined, version: 0 } }
  })

// Collect all Text strings of the drawing.
const texts = async (ui: any) => {
  const out: string[] = []
  for (const t of (await ui.findAll?.({ type: 'Text' })) ?? []) out.push(t.text)
  return out
}

const each = async (
  $: any,
  fn: (ui: any, cols: number, surface: string) => Promise<void>,
) => {
  for (const surface of SURFACES)
    for (const cols of WIDTHS) {
      const ui = await $.ui.mount({ ...PANE(cols), surface })
      try {
        await fn(ui, cols, surface)
      } finally {
        await ui.unmount()
      }
    }
}

const has = async (ui: any, re: RegExp) => expect(await ui.find({ type: 'Text', text: re })).toBeTruthy()
const hasNot = async (ui: any, re: RegExp) => expect(await ui.find({ type: 'Text', text: re })).toBeFalsy()

test('empty state', async ($, on) => {
  await each($, async ui => {
    await has(ui, /No subagents yet\./)
    await has(ui, /SUBAGENTS · 0(\/0| running · 0 total)/)
    await has(ui, /FILES/)
    await has(ui, /No files changed this session\./)
  })
})

test('running agent at 50% context', async ($, on) => {
  seed(on, [agent(1)], repo('main'))
  await each($, async ui => {
    await has(ui, /SUBAGENTS · 1(\/1| running · 1 total)/)
    await has(ui, /^[✢✳✶✻✽] general-purpose/)
    expect((await ui.find({ type: 'Text', text: /^[✢✳✶✻✽]$/ }))?.props?.color).toBe('#D97757')
    await has(ui, /50% 50\.0k\/100\.?…?0?k?/)
    await has(ui, /sonnet · effort/)
    await has(ui, /task number 1/)
    await hasNot(ui, /more/)
  })
  const ui = await $.ui.mount({ ...PANE(40), surface: 'desktop' })
  await has(ui, /FILES · main/)
  expect(await ui.find({ type: 'Button' })).toBeFalsy()
  await ui.unmount()
})

test('agent at 95% context', async ($, on) => {
  seed(on, [agent(1, { tokens: 95000 })], undefined)
  await each($, async ui => {
    await has(ui, /95% 95\.0k\/100\.?…?0?k?/)
    await has(ui, /█+ 95%/)
  })
})

test('finished agent is dimmed and can be cleared', async ($, on) => {
  seed(on, [agent(1, { status: 'completed', endTime: Date.now() - 1000 }), agent(2, { status: 'failed', endTime: Date.now() })], undefined)
  await each($, async ui => {
    await has(ui, /SUBAGENTS · 0(\/2| running · 2 total)/)
    await has(ui, /^✻ general-purpose/)
    const icons = (await ui.findAll({ type: 'Text', text: /^✻$/ })).map((t: any) => t.props?.color)
    expect(icons).toContain('green')
    expect(icons).toContain('red')
    expect((await ui.find({ type: 'Text', text: /^✻ general-purpose/ }))?.props?.dimColor ?? true).toBeTruthy()
    expect(await ui.find({ type: 'Button' })).toBeTruthy()
  })
})

test('8 agents show +2 more', async ($, on) => {
  seed(on, Array.from({ length: 8 }, (_, i) => agent(i)), undefined)
  await each($, async ui => {
    await has(ui, /SUBAGENTS · 8(\/8| running · 8 total)/)
    await has(ui, /^\+2 more$/)
    await hasNot(ui, /task number 6/)
  })
})

test('long description and path stay clipped at narrow width', async ($, on) => {
  const long = 'x'.repeat(120)
  seed(
    on,
    [agent(1, { description: long })],
    repo('b', [{ code: 'M', path: '/r/' + 'a/'.repeat(40) + 'file.ts', add: 1, del: 1 }]),
    [{ path: '/r/' + 'a/'.repeat(40) + 'file.ts', edits: 1, last: 1 }],
  )
  await each($, async (ui, cols) => {
    const d = await ui.find({ type: 'Text', text: /^…?x+$/ })
    expect(d!.text.length).toBeLessThanOrEqual(cols)
    const p = await ui.find({ type: 'Text', text: /file\.ts/ })
    expect(p!.text.length).toBeLessThanOrEqual(cols)
  })
})

test('git repo with 12 files', async ($, on) => {
  seed(on, undefined, repo('feat/x', Array.from({ length: 12 }, (_, i) => file(i + 1))), mine(12))
  await each($, async ui => {
    await has(ui, /^⎇ FILES · feat\/x/)
    await has(ui, /^└── src\/$/)
    await has(ui, /^    ├── M f1\.ts/)
    await has(ui, /^\+2 more$/)
    await has(ui, /12 files · \+78 −12/)
    await hasNot(ui, /f11\.ts/)
  })
})

test('clean tree', async ($, on) => {
  seed(on, undefined, repo('main'), [])
  await each($, async ui => {
    await has(ui, /No files changed this session\./)
    await hasNot(ui, /files ·/)
  })
})

test('not a repository', async ($, on) => {
  seed(on, undefined, { isRepo: false, branch: '', root: '', files: [] })
  await each($, async ui => {
    await has(ui, /FILES · no repository/)
  })
})

test('nested files render as a tree', async ($, on) => {
  const fs = [
    { code: 'M', path: '/r/README.md', add: 1, del: 0 },
    { code: '?', path: '/r/src/hooks/a.ts', add: 0, del: 0 },
    { code: 'M', path: '/r/src/hooks/b.ts', add: 2, del: 1 },
    { code: 'A', path: '/r/src/util.ts', add: 5, del: 0 },
  ]
  seed(on, undefined, repo('b', fs), fs.map((f, i) => ({ path: f.path, edits: 1, last: i })))
  const ui = await $.ui.mount({ ...PANE(40), surface: 'terminal' })
  await has(ui, /^├── src\/$/)
  await has(ui, /^│   ├── hooks\/$/)
  await has(ui, /^│   │   ├── \? a\.ts$/)
  await has(ui, /^│   │   └── M b\.ts \+2 −1$/)
  await has(ui, /^│   └── A util\.ts \+5 −0$/)
  await has(ui, /^└── M README\.md \+1 −0$/)
  await ui.unmount()
})

test('buildTree folds single-child dirs and sorts dirs first', async () => {
  const rows = buildTree([
    { code: 'M', path: 'z.ts', add: 0, del: 0 },
    { code: 'M', path: 'a/b/c/d.ts', add: 0, del: 0 },
  ])
  expect(rows.map(r => r.prefix + r.name)).toEqual(['├── a/b/c/', '│   └── d.ts', '└── z.ts'])
})

test('parsePr maps checks and review decisions', async () => {
  const pr = parsePr({
    number: 7,
    title: 't',
    url: 'u',
    isDraft: false,
    reviewDecision: '',
    latestReviews: [{ author: { login: 'bob' }, state: 'COMMENTED' }],
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'build', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' },
      { __typename: 'CheckRun', name: 'e2e', status: 'IN_PROGRESS', conclusion: '' },
      { __typename: 'CheckRun', name: 'deploy', status: 'COMPLETED', conclusion: 'SKIPPED' },
      { __typename: 'StatusContext', context: 'ci/legacy', state: 'ERROR' },
    ],
  }, 1)
  expect(pr.checks.map(c => c.state)).toEqual(['pass', 'fail', 'pending', 'skipped', 'fail'])
  expect(pr.checks[4]!.name).toBe('ci/legacy')
  expect(pr.review.decision).toBe('COMMENTED')
  expect(parsePr({ reviewDecision: 'APPROVED' }).review.decision).toBe('APPROVED')
  expect(parsePr({ reviewDecision: 'CHANGES_REQUESTED' }).review.decision).toBe('CHANGES_REQUESTED')
  expect(parsePr({}).review.decision).toBe('NONE')
})

const prOk = (over: Record<string, unknown> = {}) => ({
  status: 'ok',
  number: 12,
  title: 'Add feature',
  url: 'https://x',
  isDraft: false,
  checks: [
    { name: 'build', state: 'pass' },
    { name: 'e2e', state: 'pending' },
    { name: 'lint', state: 'fail' },
  ],
  review: { decision: 'APPROVED', reviewers: [{ login: 'ana', state: 'APPROVED' }] },
  checkedAt: Date.now() - 3000,
  ...over,
})

test('PR with checks and approved review', async ($, on) => {
  seed(on, undefined, repo('feat'), [], prOk())
  await each($, async ui => {
    await has(ui, /^⇅ PR #12 · Add/)
    await has(ui, /^Workflows ✓1 ✗1 ●1$/)
    await has(ui, /✓ Approved/)
    expect((await ui.findAll({ type: 'Button' })).length).toBe(2)
  })
  const ui = await $.ui.mount({ ...PANE(40), surface: 'terminal' })
  const rows = (await ui.findAll({ type: 'Text', text: /^[✓✗●] (build|e2e|lint)$/ })).map((t: any) => t.text)
  expect(rows).toEqual(['✗ lint', '● e2e', '✓ build'])
  await has(ui, /updated \d+s ago/)
  await ui.unmount()
})

test('PR review states', async ($, on) => {
  let pr: unknown
  on('state.get', (_: any, e: any) => {
    if (e?.key === 'git') return { value: { value: { shape: 'git-2', value: repo('feat') }, version: 1 } }
    if (e?.key === 'pr') return { value: { value: { shape: 'pr-1', value: pr }, version: 1 } }
    return { value: { value: undefined, version: 0 } }
  })
  for (const [decision, label] of [
    ['CHANGES_REQUESTED', /✗ Changes requested/],
    ['COMMENTED', /» Commented/],
    ['REVIEW_REQUIRED', /○ Review required/],
  ] as const) {
    pr = prOk({ review: { decision, reviewers: [] } })
    const ui = await $.ui.mount({ ...PANE(40), surface: 'terminal' })
    await has(ui, label)
    await ui.unmount()
  }
})

test('no PR', async ($, on) => {
  seed(on, undefined, repo('main'), [], { status: 'none', checks: [], review: { decision: 'NONE', reviewers: [] }, checkedAt: 1 })
  const ui = await $.ui.mount({ ...PANE(40), surface: 'terminal' })
  await has(ui, /No PR for this branch\./)
  await ui.unmount()
})

test('no gh', async ($, on) => {
  seed(on, undefined, repo('main'), [], { status: 'no-gh', checks: [], review: { decision: 'NONE', reviewers: [] }, checkedAt: 1 })
  const ui = await $.ui.mount({ ...PANE(40), surface: 'terminal' })
  await has(ui, /gh not available/)
  await ui.unmount()
})

test('narrow widths keep PR rows within the pane', async ($, on) => {
  seed(on, undefined, repo('feat'), [], prOk({ title: 'y'.repeat(80) }))
  await each($, async (ui, cols) => {
    const t = await ui.find({ type: 'Text', text: /^⇅ PR #12/ })
    expect(t!.text.length).toBeLessThanOrEqual(cols)
  })
})

test('workTree resolves the linked worktree, not the main/bare root', async () => {
  const fake = (tops: Record<string, string>, cwd: string) => ({
    session: { cwd: async () => cwd, repo: async () => ({ root: '/bare', remote: null }) },
    process: {
      run: async (_argv: string[], o: { cwd: string }) =>
        tops[o.cwd] ? { exitCode: 0, stdout: tops[o.cwd] + '\n', stderr: '' } : { exitCode: 128, stdout: '', stderr: 'fatal' },
    },
  })
  // session moved into the worktree
  expect(await workTree(fake({ '/bare/wt': '/bare/wt' }, '/bare/wt'))).toBe('/bare/wt')
  // session still at the bare root: fall back to the latest edited file's worktree
  const files = [
    { path: '/bare/old/a.py', edits: 1, last: 1 },
    { path: '/bare/wt/pkg/b.py', edits: 1, last: 2 },
  ]
  expect(await workTree(fake({ '/bare/wt/pkg': '/bare/wt' }, '/bare'), files)).toBe('/bare/wt')
  // nothing resolves: session repo root
  expect(await workTree(fake({}, '/bare'))).toBe('/bare')
})
