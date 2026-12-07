import { atom, read, update } from 'claude-code'
import type { Register } from 'claude-code'

import type { AgentSnap, GitFile, GitInfo, PrCheck, PrDecision, PrInfo, SessionFile } from '../types'

const PANE = 'side-panes'
const MAX_AGENTS = 6
const MAX_FILES = 10
const MAX_CHECKS = 6
const DONE = ['completed', 'failed', 'killed']
const SPARK = ['✢', '✳', '✶', '✻', '✽']
const CLAUDE_ORANGE = '#D97757'
const PR_FIELDS = 'number,title,url,isDraft,statusCheckRollup,reviewDecision,latestReviews'


const agents = atom({ plugin: 'side-panes', key: 'agents' } as const, [], {
  shape: 'agents-1',
})
const gitAtom = atom(
  { plugin: 'side-panes', key: 'git' } as const,
  { isRepo: true, branch: '', root: '', files: [] },
  { shape: 'git-2' },
)
const filesAtom = atom({ plugin: 'side-panes', key: 'files' } as const, [], {
  shape: 'files-1',
})
const FILE_TOOLS = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']
const prAtom = atom(
  { plugin: 'side-panes', key: 'pr' } as const,
  { status: 'loading', checks: [], review: { decision: 'NONE', reviewers: [] }, checkedAt: 0 },
  { shape: 'pr-1' },
)

export const sparkOf = (status: string, now = Date.now()) =>
  DONE.includes(status) ? '✻' : SPARK[Math.floor(now / 2000) % SPARK.length]!
export const sparkColor = (status: string) =>
  status === 'completed' ? 'green' : status === 'failed' ? 'red' : status === 'killed' ? 'gray' : CLAUDE_ORANGE


const fmtTok = (n: number) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n))
const fmtTime = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000))
  return s >= 60 ? `${Math.floor(s / 60)}m${s % 60}s` : `${s}s`
}
const bar = (pct: number, width = 10) => {
  const n = Math.min(width, Math.round((pct / 100) * width))
  return '█'.repeat(n) + '░'.repeat(width - n)
}
const CHECK = {
  pass: { icon: '✓', color: 'green' },
  fail: { icon: '✗', color: 'red' },
  pending: { icon: '●', color: 'yellow' },
  skipped: { icon: '-', color: undefined },
} as const
const REVIEW: Record<PrDecision, { label: string; color?: string }> = {
  APPROVED: { label: '✓ Approved', color: 'green' },
  CHANGES_REQUESTED: { label: '✗ Changes requested', color: 'red' },
  COMMENTED: { label: '» Commented', color: 'yellow' },
  REVIEW_REQUIRED: { label: '○ Review required' },
  NONE: { label: '○ No reviews yet' },
}
const clip = (s: string, w: number) => (s.length > w ? '…' + s.slice(s.length - w + 1) : s)

const clipEnd = (s: string, w: number) => (s.length > w ? s.slice(0, Math.max(0, w - 1)) + '…' : s)

export type TreeRow = { prefix: string; name: string; file?: GitFile }
type Node = { dirs: Map<string, Node>; files: GitFile[] }

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })

/** Changed files as tree rows: dirs first, then files, single-child dir chains folded. */
export const buildTree = (files: GitFile[]): TreeRow[] => {
  const root: Node = { dirs: new Map(), files: [] }
  for (const f of files) {
    const parts = f.path.split('/').filter(Boolean)
    let n = root
    for (const d of parts.slice(0, -1)) {
      if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] })
      n = n.dirs.get(d)!
    }
    n.files.push(f)
  }
  const rows: TreeRow[] = []
  const walk = (n: Node, prefix: string) => {
    const kids: { name: string; node?: Node; file?: GitFile }[] = [
      ...[...n.dirs.keys()].sort(byName).map(k => {
        let name = k
        let node = n.dirs.get(k)!
        while (node.files.length === 0 && node.dirs.size === 1) {
          const [sub, child] = [...node.dirs][0]!
          name += '/' + sub
          node = child
        }
        return { name: name + '/', node }
      }),
      ...[...n.files]
        .sort((a, b) => byName(a.path.split('/').pop()!, b.path.split('/').pop()!))
        .map(f => ({ name: f.path.split('/').pop() ?? f.path, file: f })),
    ]
    kids.forEach((k, i) => {
      const last = i === kids.length - 1
      rows.push({ prefix: prefix + (last ? '└── ' : '├── '), name: k.name, file: k.file })
      if (k.node) walk(k.node, prefix + (last ? '    ' : '│   '))
    })
  }
  walk(root, '')
  return rows
}

const checkState = (c: any): PrCheck['state'] => {
  if (c?.__typename === 'StatusContext' || (c?.state && !c?.status)) {
    const s = String(c.state).toUpperCase()
    return s === 'SUCCESS' ? 'pass' : s === 'FAILURE' || s === 'ERROR' ? 'fail' : 'pending'
  }
  if (String(c?.status).toUpperCase() !== 'COMPLETED') return 'pending'
  const k = String(c?.conclusion).toUpperCase()
  if (k === 'SUCCESS') return 'pass'
  if (k === 'SKIPPED' || k === 'NEUTRAL') return 'skipped'
  return 'fail'
}

/** `gh pr view --json …` output to the pane's PR state. */
export const parsePr = (raw: any, now = Date.now()): PrInfo => {
  const checks: PrCheck[] = (raw?.statusCheckRollup ?? []).map((c: any) => ({
    name: String(c?.name || c?.context || 'check'),
    state: checkState(c),
  }))
  const reviewers = (raw?.latestReviews ?? []).map((r: any) => ({
    login: String(r?.author?.login ?? '?'),
    state: String(r?.state ?? ''),
  }))
  const d = String(raw?.reviewDecision ?? '')
  const decision: PrDecision =
    d === 'APPROVED' || d === 'CHANGES_REQUESTED' || d === 'REVIEW_REQUIRED'
      ? d
      : reviewers.some((r: { state: string }) => r.state === 'COMMENTED')
        ? 'COMMENTED'
        : 'NONE'
  return {
    status: 'ok',
    number: raw?.number,
    title: raw?.title,
    url: raw?.url,
    isDraft: !!raw?.isDraft,
    checks,
    review: { decision, reviewers },
    checkedAt: now,
  }
}


export const parseNumstat = (out: string) => {
  const m = new Map<string, { add: number; del: number }>()
  for (const l of out.split('\n').filter(Boolean)) {
    const [x, y, ...p] = l.split('\t')
    m.set(p.join('\t'), { add: Number(x) || 0, del: Number(y) || 0 })
  }
  return m
}

const open = async ($: any, asked: boolean) => {
  await $.ui.open({ id: PANE, title: 'Agents & Git', backgroundColor: 'transparent' })
  return asked
}

const refreshAgents = async ($: any) => {
  const live = await $.agent.list()
  const now = Date.now()
  await update($, agents, (list: AgentSnap[]) => {
    const byId = new Map(list.map(a => [a.id, a]))
    const seen = new Set<string>()
    for (const a of live) {
      seen.add(a.id)
      const prev = byId.get(a.id)
      const done = DONE.includes(a.status)
      byId.set(a.id, {
        id: a.id,
        type: a.type,
        description: a.description,
        model: a.model,
        effort: a.effort === undefined ? undefined : String(a.effort),
        tokens: a.tokenCount,
        window: a.contextWindowSize,
        status: a.status,
        startTime: a.startTime,
        endTime: done ? (prev?.endTime ?? now) : undefined,
      })
    }
    // Gone from the engine's list: keep the last snapshot, mark finished.
    for (const [id, a] of byId) {
      if (!seen.has(id) && !DONE.includes(a.status)) {
        byId.set(id, { ...a, status: 'completed', endTime: a.endTime ?? now })
      }
    }
    const next = [...byId.values()].sort((x, y) => y.startTime - x.startTime).slice(0, 100)
    return JSON.stringify(next) === JSON.stringify(list) ? list : next
  })
}

const toplevel = async ($: any, cwd: string): Promise<string | null> => {
  try {
    const r = await $.process.run(['git', 'rev-parse', '--show-toplevel'], { cwd })
    const top = r.exitCode === 0 ? r.stdout.trim() : ''
    return top || null
  } catch {
    return null
  }
}

/**
 * The git working tree the session works in. `$.session.repo().root` is the
 * main working tree even inside a linked worktree (and a bare repo's folder in
 * a bare + worktrees layout, where `git status` fails), so ask git from the
 * session's directory, then from the most recently edited file's folder.
 */
export const workTree = async ($: any, mine: SessionFile[] = []): Promise<string | null> => {
  const cwd: string = await $.session.cwd()
  const fromCwd = await toplevel($, cwd)
  if (fromCwd) return fromCwd
  const latest = [...mine].sort((a, b) => b.last - a.last)[0]
  if (latest) {
    const dir = latest.path.slice(0, latest.path.lastIndexOf('/')) || '/'
    const fromFile = await toplevel($, dir)
    if (fromFile) return fromFile
  }
  const repo = await $.session.repo()
  return repo ? repo.root : null
}

let prBranch: string | null = null
const refreshGit = async ($: any) => {
  const mine: SessionFile[] = await read($, filesAtom)
  const set = (info: GitInfo) =>
    update($, gitAtom, (old: GitInfo) => (JSON.stringify(old) === JSON.stringify(info) ? old : info))
  const root = await workTree($, mine)
  if (!root) {
    await set({ isRepo: false, branch: '', root: '', files: [] })
    return
  }
  const run = (argv: string[]) => $.process.run(argv, { cwd: root })
  const br = await run(['git', 'rev-parse', '--abbrev-ref', 'HEAD'])
  const branch = br.exitCode === 0 ? br.stdout.trim() : 'no commits'
  if (branch !== prBranch) {
    prBranch = branch
    void refreshPr($).catch(() => {})
  }
  const rel = (f: string) => (f.startsWith(root + '/') ? f.slice(root.length + 1) : f)
  const inRepo = mine.filter(f => f.path.startsWith(root + '/'))
  if (inRepo.length === 0) {
    await set({ isRepo: true, branch, root, files: [] })
    return
  }
  const rels = inRepo.map(f => rel(f.path))
  const [st, ns] = await Promise.all([
    run(['git', 'status', '--porcelain=v1', '--', ...rels]),
    run(['git', 'diff', '--numstat', 'HEAD', '--', ...rels]),
  ])
  const stats = parseNumstat(ns.exitCode === 0 ? ns.stdout : '')
  const codes = new Map<string, string>()
  for (const l of st.stdout.split('\n').filter(Boolean)) {
    const c = l.slice(0, 2).trim()
    codes.set(l.slice(3).split(' -> ').pop() ?? '', c === '??' ? '?' : (c[0] ?? '·'))
  }
  const files: GitFile[] = []
  for (const f of inRepo) {
    const r = rel(f.path)
    const code = codes.get(r) ?? '·'
    let s = stats.get(r)
    if (!s && code === '?') {
      const u = await run(['git', 'diff', '--no-index', '--numstat', '--', '/dev/null', r])
      s = parseNumstat(u.stdout).values().next().value
    }
    files.push({ code, path: f.path, add: s?.add ?? 0, del: s?.del ?? 0 })
  }
  await set({ isRepo: true, branch, root, files })
}

export const openCommand = (platform?: string, url = ''): string[] =>
  platform === 'windows' ? ['cmd.exe', '/c', 'start', '', url]
  : platform === 'wsl' ? ['wslview', url]
  : platform === 'linux' ? ['xdg-open', url]
  : ['open', url]

/** Opens `url` in the browser; when that fails, copies it so it can be pasted. */
export const openUrl = async ($: any, url: string, surface?: string) => {
  let why = ''
  try {
    const { platform } = await $.session.info()
    const r = await $.process.run(openCommand(platform, url), { cwd: '/' })
    if (r.exitCode === 0) return
    why = r.stderr.trim().split('\n')[0] || `exit ${r.exitCode}`
  } catch (err) {
    why = String((err as Error)?.message ?? err).split('\n')[0]!
  }
  await $.ui.copy({ text: url, surface }).catch(() => {})
  $.ui.log(`side-panes: could not open the browser (${why}); PR url copied to the clipboard`, { to: 'debug' })
}

let prBusy = false
const refreshPr = async ($: any) => {
  if (prBusy) return
  prBusy = true
  const empty = { checks: [], review: { decision: 'NONE' as const, reviewers: [] } }
  try {
    const root = await workTree($, await read($, filesAtom))
    let info: PrInfo
    if (!root) {
      info = { status: 'none', ...empty, checkedAt: Date.now() }
    } else {
      let r: { exitCode: number | null; stdout: string; stderr: string } | undefined
      try {
        r = await $.process.run(['gh', 'pr', 'view', '--json', PR_FIELDS], { cwd: root })
      } catch {
        r = undefined
      }
      const now = Date.now()
      if (!r) info = { status: 'no-gh', ...empty, checkedAt: now, error: 'gh CLI not found' }
      else if (r.exitCode === 0) {
        try {
          info = parsePr(JSON.parse(r.stdout), now)
        } catch {
          info = { status: 'error', ...empty, checkedAt: now, error: 'could not read gh output' }
        }
      } else if (/no pull requests? found|no open pull requests|no git remotes|none of the git remotes/i.test(r.stderr))
        info = { status: 'none', ...empty, checkedAt: now }
      else if (/auth|logged in|gh auth login|command not found|not found: gh/i.test(r.stderr))
        info = { status: 'no-gh', ...empty, checkedAt: now, error: r.stderr.trim().split('\n')[0] }
      else info = { status: 'error', ...empty, checkedAt: now, error: r.stderr.trim().split('\n')[0] }
    }
    await update($, prAtom, () => info)
  } catch (err) {
    await update($, prAtom, () => ({
      status: 'error' as const,
      ...empty,
      checkedAt: Date.now(),
      error: String((err as Error)?.message ?? err).split('\n')[0],
    }))
  } finally {
    prBusy = false
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'side-panes',
      description: 'Open the subagents and session files pane',
    })
    void open($, false)
    $.clock.every(2000, () => void refreshAgents($).catch(() => {}))
    $.clock.every(3000, () => void refreshGit($).catch(() => {}))
    $.clock.every(10000, () => void refreshPr($).catch(() => {}))
    prBranch = null
    prBusy = false
    await update($, prAtom, () => ({
      status: 'loading' as const,
      checks: [],
      review: { decision: 'NONE' as const, reviewers: [] },
      checkedAt: 0,
    }))
    void refreshPr($).catch(() => {})
    // The first lookup can run before the session dir/gh are ready: retry fast until it answers.
    $.clock.every(2000, async () => {
      const cur = await read($, prAtom)
      if (cur.status === 'loading' || cur.status === 'error') await refreshPr($).catch(() => {})
    })
    void refreshAgents($).catch(() => {})
    void refreshGit($).catch(() => {})
    return next(e)
  })

  on('command.run', { command: 'side-panes' }, async $ => {
    await open($, true)
    return { text: 'Side panes opened.' }
  })

  on('agent.spawn', async ($, e, next) => {
    const out = await next(e)
    void refreshAgents($).catch(() => {})
    return out
  })

  on('tool.call', async ($, e, next) => {
    const out = await next(e)
    const path = (e as any).file_path ?? (e as any).notebook_path
    if (FILE_TOOLS.includes((e as any).tool) && typeof path === 'string') {
      const now = Date.now()
      await update($, filesAtom, (list: SessionFile[]) => {
        const prev = list.find(f => f.path === path)
        const rest = list.filter(f => f.path !== path)
        return [{ path, edits: (prev?.edits ?? 0) + 1, last: now }, ...rest].slice(0, 200)
      })
    }
    void refreshGit($).catch(() => {})
    const ev = e as any
    const cmd = String(ev.command ?? ev.input?.command ?? '')
    if (ev.tool === 'Bash' && /\bgh\s+pr\b|\bgit\s+push\b/.test(cmd)) void refreshPr($).catch(() => {})
    return out
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e)
    const list = await read($, agents)
    const g = await read($, gitAtom)
    const mine = await read($, filesAtom)
    const running = list.filter(a => !DONE.includes(a.status)).length
    const now = Date.now()
    const cols = e.props?.bodyColumns ?? 40
    const w = Math.max(10, cols - 12)
    const shown = list.slice(0, MAX_AGENTS)
    const stat = new Map(g.files.map(f => [f.path, f]))
    const rows = mine.map(f => ({ ...f, ...(stat.get(f.path) ?? { code: '·', add: 0, del: 0 }) }))
    const relOf = (f: string) => (g.root && f.startsWith(g.root + '/') ? f.slice(g.root.length + 1) : f)
    const add = rows.reduce((n, f) => n + f.add, 0)
    const del = rows.reduce((n, f) => n + f.del, 0)
    const pr = await read($, prAtom)
    const treeRows: TreeRow[] = []
    let nFiles = 0
    for (const r of buildTree(rows.map(f => ({ code: f.code, path: relOf(f.path), add: f.add, del: f.del })))) {
      if (r.file && ++nFiles > MAX_FILES) break
      treeRows.push(r)
    }
    // drop trailing dir rows whose files were all cut
    while (treeRows.length && !treeRows[treeRows.length - 1]!.file) treeRows.pop()
    const order = { fail: 0, pending: 1, pass: 2, skipped: 3 }
    const checks = [...pr.checks].sort((a, b) => order[a.state] - order[b.state])
    const count = (st: PrCheck['state']) => pr.checks.filter(c => c.state === st).length
    const ago = pr.checkedAt ? `updated ${fmtTime(now - pr.checkedAt)} ago` : ''
    const colorOf = (c: string) =>
      c === 'M' ? 'yellow' : c === 'A' || c === '?' ? 'green' : c === 'D' ? 'red' : 'cyan'
    return (
      <Box flexDirection="column">
        <Text bold>
          {clip(cols < 34 ? `SUBAGENTS · ${running}/${list.length}` : `SUBAGENTS · ${running} running · ${list.length} total`, cols)}
        </Text>
        {list.length === 0 && <Text dimColor>No subagents yet.</Text>}
        {shown.map(a => {
          const done = DONE.includes(a.status)
          const pct = a.window ? Math.round((a.tokens / a.window) * 100) : 0
          const color = pct >= 90 ? 'red' : pct >= 70 ? 'yellow' : 'green'
          return (
            <Box flexDirection="column" marginTop={1}>
              <Text dimColor={done} bold={!done}>
                <Text color={sparkColor(a.status)} dimColor={false}>{sparkOf(a.status, now)}</Text>
                {' ' + clipEnd(`${a.type} · ${fmtTime((a.endTime ?? now) - a.startTime)}`, cols - 2)}
              </Text>
              <Text dimColor>{clip(a.description, w + 4)}</Text>
              <Text dimColor={done}>
                {clip(`${a.model ?? '?'} · effort ${a.effort ?? '—'}`, cols)}
              </Text>
              <Text color={done ? undefined : color} dimColor={done}>
                {clip(`${bar(pct, Math.max(4, Math.min(10, cols - 17)))} ${pct}% ${fmtTok(a.tokens)}/${a.window ? fmtTok(a.window) : '?'}`, cols)}
              </Text>
            </Box>
          )
        })}
        {list.length > shown.length && <Text dimColor>+{list.length - shown.length} more</Text>}
        {list.some(a => DONE.includes(a.status)) && (
          <Box marginTop={1}>
            <Button
              onPress={() =>
                update($, agents, (l: AgentSnap[]) => l.filter(a => !DONE.includes(a.status)))
              }
            >
              clear finished
            </Button>
          </Box>
        )}
        <Box flexDirection="column" marginTop={1}>
          <Text bold>{clip(`⎇ FILES · ${g.isRepo ? g.branch || 'detached' : 'no repository'}`, cols)}</Text>
          {rows.length === 0 && <Text dimColor>No files changed this session.</Text>}
          {treeRows.map(r => {
            const maxPre = Math.max(4, cols - 10)
            const prefix = r.prefix.length > maxPre ? '…' + r.prefix.slice(-(maxPre - 1)) : r.prefix
            if (!r.file) return <Text dimColor>{clip(prefix + r.name, cols)}</Text>
            const f = r.file
            const stat = (f.add || f.del) > 0 ? ` +${f.add} −${f.del}` : ''
            const room = Math.max(4, cols - prefix.length - 2 - stat.length)
            return (
              <Text>
                <Text dimColor>{prefix}</Text>
                <Text color={colorOf(f.code)}>{f.code}</Text> {clip(r.name, room)}
                {stat && <Text dimColor>{stat}</Text>}
              </Text>
            )
          })}
          {rows.length > MAX_FILES && <Text dimColor>+{rows.length - MAX_FILES} more</Text>}
          {rows.length > 0 && (
            <Text dimColor>
              {rows.length} files · +{add} −{del}
            </Text>
          )}
          {rows.length > 0 && (
            <Box marginTop={1}>
              <Button onPress={() => update($, filesAtom, () => [])}>clear files</Button>
            </Box>
          )}
        </Box>
        <Box flexDirection="column" marginTop={1}>
          <Text bold>
            {clipEnd(
              pr.status === 'ok'
                ? `⇅ PR #${pr.number}${pr.isDraft ? ' (draft)' : ''} · ${pr.title ?? ''}`
                : '⇅ PULL REQUEST',
              cols,
            )}
          </Text>
          {!g.isRepo && <Text dimColor>Not a git repository.</Text>}
          {g.isRepo && pr.status === 'loading' && <Text dimColor>Loading…</Text>}
          {g.isRepo && pr.status === 'none' && <Text dimColor>No PR for this branch.</Text>}
          {g.isRepo && pr.status === 'no-gh' && (
            <Text dimColor>{clip('gh not available / not authenticated.', cols)}</Text>
          )}
          {g.isRepo && pr.status === 'error' && <Text color="red">{clip(`gh error: ${pr.error ?? '?'}`, cols)}</Text>}
          {g.isRepo && pr.status === 'ok' && (
            <Box flexDirection="column">
              <Box flexDirection="column" marginTop={1}>
                <Text bold>
                  {'Workflows '}
                  <Text color="green">✓{count('pass')}</Text> <Text color="red">✗{count('fail')}</Text>{' '}
                  <Text color="yellow">●{count('pending')}</Text>
                </Text>
                {pr.checks.length === 0 && <Text dimColor>No checks.</Text>}
                {checks.slice(0, MAX_CHECKS).map(c => (
                  <Text dimColor={c.state === 'skipped'}>
                    <Text color={CHECK[c.state].color}>{CHECK[c.state].icon}</Text> {clip(c.name, cols - 2)}
                  </Text>
                ))}
                {checks.length > MAX_CHECKS && <Text dimColor>+{checks.length - MAX_CHECKS} more</Text>}
                <Box flexDirection="row">
                  <Button onPress={() => void refreshPr($).catch(() => {})}>refresh</Button>
                  <Text dimColor> {ago}</Text>
                </Box>
                {pr.url && (
                  <Box flexDirection="row">
                    <Button onPress={(press: any) => void openUrl($, pr.url!, press?.surface).catch(() => {})}>open in browser ↗</Button>
                  </Box>
                )}
              </Box>
              <Box flexDirection="column" marginTop={1}>
                <Text bold>Code review</Text>
                <Text color={REVIEW[pr.review.decision].color} dimColor={REVIEW[pr.review.decision].color === undefined}>
                  {clip(REVIEW[pr.review.decision].label, cols)}
                </Text>
                {pr.review.reviewers.slice(0, 5).map(r => (
                  <Text dimColor>{clip(`  ${r.login}: ${r.state.toLowerCase().replace('_', ' ')}`, cols)}</Text>
                ))}
                <Box flexDirection="row">
                  <Button onPress={() => void refreshPr($).catch(() => {})}>refresh</Button>
                  <Text dimColor> {ago}</Text>
                </Box>
              </Box>
            </Box>
          )}
        </Box>
      </Box>
    )
  })
}
