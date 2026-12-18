import { atom, read, update } from 'claude-code'
import type { Hook, Register } from 'claude-code'

import type { Actor, Data, Status, Task, UiState } from '../types'
import {
  STATUSES,
  STATUS_COLOR,
  STATUS_TEXT,
  colorOf,
  counts,
  createTasks,
  emptyData,
  initialUi,
  isFiltering,
  isStatus,
  listText,
  normalise,
  progress,
  setLabelColor,
  updateTask,
  visibleRows,
} from './model'
import type { NewTask, Outcome, Patch } from './model'

const PLUGIN = 'task-tracker'
const PANE = 'tasks'
const FILE = '.claude/tasks.json'

type D = Parameters<Hook<'session.start'>>[0]

// Change a tag when the fields of its value change: it declines what an
// earlier version stored, which outlives a reload.
const dataAtom = atom({ plugin: 'task-tracker', key: 'data' } as const, emptyData(), {
  shape: 'data-1',
})
const uiAtom = atom({ plugin: 'task-tracker', key: 'ui' } as const, initialUi(), {
  shape: 'ui-1',
})

const GUIDE = [
  'Task tracker (local, shown in the "Görevler" pane). Use the task_* tools of the task-tracker server:',
  '- After you write a plan, record it with task_create: one top-level task (epic) with `subtasks`. Only two levels exist (epic → subtask).',
  '- Keep the tracker true as you work: set a task to in_progress when you start it, completed when it is done, blocked (with a `note` saying why) when you are stuck.',
  '- Put issue and PR URLs you actually have (from `gh` output or the user) into links; never guess a URL.',
  '- Reuse existing labels (task_list shows them on tasks); write titles in the language the user uses.',
].join('\n')

const text = (v: unknown): string | undefined =>
  typeof v === 'string' ? v : undefined

const strings = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : undefined

function newTask(v: unknown): NewTask | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const o = v as Record<string, unknown>
  const title = text(o.title)
  if (title === undefined) return undefined
  return {
    title,
    description: text(o.description),
    labels: strings(o.labels),
    status: isStatus(o.status) ? o.status : undefined,
    links: o.links,
  }
}

const TASK_PROPS = {
  title: { type: 'string' },
  description: { type: 'string' },
  labels: { type: 'array', items: { type: 'string' } },
  status: { type: 'string', enum: [...STATUSES] },
  links: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['issue', 'pr', 'doc', 'other'] },
        url: { type: 'string' },
        title: { type: 'string' },
      },
      required: ['url'],
    },
  },
}

// ---- persistence: .claude/tasks.json is the truth, the atom is its mirror

async function load($: D): Promise<Data> {
  let raw: string
  try {
    raw = await $.fs.read(FILE)
  } catch (err) {
    const message = String((err as { message?: unknown })?.message ?? err)
    if (/ENOENT|no such file|not found/i.test(message)) return emptyData()
    throw err
  }
  if (raw.trim() === '') return emptyData()
  try {
    return normalise(JSON.parse(raw))
  } catch {
    throw new Error(`${FILE} is not valid JSON; fix or remove it`)
  }
}

async function sync($: D): Promise<Data> {
  const loaded = await load($)
  await update($, dataAtom, () => loaded)
  return loaded
}

let queue: Promise<unknown> = Promise.resolve()

function mutate<T>(
  $: D,
  change: (data: Data) => Outcome<T>,
): Promise<Outcome<T>> {
  const run = async (): Promise<Outcome<T>> => {
    const current = await load($)
    const out = change(current)
    if (out.error !== undefined) return out
    await $.fs.write(FILE, `${JSON.stringify(out.data, null, 2)}\n`)
    await update($, dataAtom, () => out.data)
    return out
  }
  const result = queue.then(run, run)
  queue = result.catch(() => undefined)
  return result
}

export const register: Register = on => {
  // ---- session start: command, tools, first load

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'gorevler',
      description: 'Görev panelini aç (epic ve alt görevler)',
    })

    await $.tool.register({
      name: 'task_create',
      title: 'Create task',
      isDeferred: false,
      description:
        'Create a task, or an epic with subtasks in one call. A top-level task becomes an epic once it has subtasks. Only two levels exist: give `parent` (an existing top-level task id) to add one subtask, or `subtasks` to create several under the new task. Call this right after you produce a plan. Labels you name that do not exist are created with a color.',
      inputSchema: {
        type: 'object',
        properties: {
          ...TASK_PROPS,
          parent: { type: 'string', description: 'Id of a top-level task, e.g. T-3' },
          subtasks: {
            type: 'array',
            items: { type: 'object', properties: TASK_PROPS, required: ['title'] },
          },
        },
        required: ['title'],
      },
    })
    await $.tool.register({
      name: 'task_update',
      title: 'Update task',
      isDeferred: false,
      description:
        'Update a task by id: status (created, in_progress, blocked, completed, cancelled), title, description, note (e.g. why blocked), labels (replaces the list) and add_links (issue/PR/doc URLs you actually have). Set in_progress when you start a task and completed when it is done.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: TASK_PROPS.status,
          title: TASK_PROPS.title,
          description: TASK_PROPS.description,
          note: { type: 'string' },
          labels: TASK_PROPS.labels,
          add_links: TASK_PROPS.links,
        },
        required: ['id'],
      },
    })
    await $.tool.register({
      name: 'task_list',
      title: 'List tasks',
      isDeferred: false,
      isReadOnly: true,
      description:
        'List tasks (one line each), optionally filtered by status, label, parent or a search query; with `id` it returns the full record of one task.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          status: TASK_PROPS.status,
          label: { type: 'string' },
          parent: { type: 'string' },
          query: { type: 'string' },
        },
      },
    })
    await $.tool.register({
      name: 'task_label',
      title: 'Set label color',
      description:
        'Create a label or change its color. Color is one of red, orange, yellow, green, blue, purple, pink, gray, or #rrggbb.',
      inputSchema: {
        type: 'object',
        properties: { name: { type: 'string' }, color: { type: 'string' } },
        required: ['name', 'color'],
      },
    })

    try {
      const loaded = await sync($)
      if (loaded.tasks.length > 0) void $.ui.open({ id: PANE, title: 'Görevler' })
    } catch (err) {
      $.ui.status(`task-tracker: ${String((err as Error).message)}`)
    }
    return next(e)
  })

  on('command.run', { command: 'gorevler' }, async $ => {
    const loaded = await sync($).catch(() => emptyData())
    await $.ui.open({ id: PANE, title: 'Görevler' })
    const c = counts(loaded)
    return {
      text: `Görevler: ${loaded.tasks.length} (işlemde ${c.in_progress}, engelli ${c.blocked}, tamamlandı ${c.completed})`,
    }
  })

  // ---- the model's side: tools

  const done = (message: string) => ({
    result: message,
    content: [{ type: 'text' as const, text: message }],
  })

  on('tool.run', { tool: 'mcp__task-tracker__task_create' }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const base = newTask(input)
    if (base === undefined) return { deny: 'title is required' }
    const out = await mutate($, d =>
      createTasks(
        d,
        {
          ...base,
          parent: text(input.parent),
          subtasks: Array.isArray(input.subtasks)
            ? input.subtasks.flatMap(s => {
                const t = newTask(s)
                return t === undefined ? [] : [t]
              })
            : undefined,
        },
        'ai',
      ),
    )
    if (out.error !== undefined) return { deny: out.error }
    void $.ui.open({ id: PANE, title: 'Görevler' })
    return done(
      `created ${out.created.length}: ${out.created.map(t => `${t.id} ${t.title}`).join('; ')}`,
    )
  })

  on('tool.run', { tool: 'mcp__task-tracker__task_update' }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const id = text(input.id)
    if (id === undefined) return { deny: 'id is required' }
    if (input.status !== undefined && !isStatus(input.status)) {
      return { deny: `status must be one of ${STATUSES.join(', ')}` }
    }
    const patch: Patch = {
      status: isStatus(input.status) ? input.status : undefined,
      title: text(input.title),
      description: text(input.description),
      note: text(input.note),
      labels: strings(input.labels),
      addLinks: input.add_links,
    }
    const out = await mutate($, d => updateTask(d, id, patch, 'ai'))
    if (out.error !== undefined) return { deny: out.error }
    const extra = out.warnings.length > 0 ? ` (${out.warnings.join('; ')})` : ''
    return done(`${out.task.id} is now ${out.task.status}${extra}`)
  })

  on('tool.run', { tool: 'mcp__task-tracker__task_list' }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const loaded = await sync($).catch((err: Error) => err)
    if (loaded instanceof Error) return { deny: loaded.message }
    return done(
      listText(loaded, {
        id: text(input.id),
        status: isStatus(input.status) ? input.status : undefined,
        label: text(input.label),
        parent: text(input.parent),
        query: text(input.query),
      }),
    )
  })

  on('tool.run', { tool: 'mcp__task-tracker__task_label' }, async ($, e) => {
    const input = e as unknown as Record<string, unknown>
    const out = await mutate($, d =>
      setLabelColor(d, text(input.name) ?? '', text(input.color) ?? ''),
    )
    if (out.error !== undefined) return { deny: out.error }
    return done(`label ${text(input.name)} → ${text(input.color)}`)
  })

  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)
    const loaded = await read($, dataAtom)
    const open = loaded.tasks.filter(
      t => t.status !== 'completed' && t.status !== 'cancelled',
    )
    const lines = open
      .slice(0, 20)
      .map(t => `- ${t.id} [${t.status}] ${t.title}${t.parentId ? ` (under ${t.parentId})` : ''}`)
    const body =
      lines.length > 0
        ? `${GUIDE}\n\nOpen tasks:\n${lines.join('\n')}${open.length > 20 ? `\n… and ${open.length - 20} more (task_list)` : ''}`
        : GUIDE
    return {
      sections: [
        ...composed.sections,
        { id: `${PLUGIN}:guide`, text: body, scope: 'session' as const },
      ],
    }
  })

  // ---- the person's side: the pane

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Input, Select, Link, Progress } = $.ui.resolve(e)
    const d = await read($, dataAtom)
    const s = await read($, uiAtom)

    const patchUi = (p: Partial<UiState>) =>
      void update($, uiAtom, v => ({ ...v, ...p }))
    const setStatus = (id: string, status: Status) =>
      void mutate($, data => updateTask(data, id, { status }, 'user' as Actor))
    const toggle = (id: string) =>
      patchUi({
        collapsed: s.collapsed.includes(id)
          ? s.collapsed.filter(x => x !== id)
          : [...s.collapsed, id],
      })

    const filtering = isFiltering(s)
    const rows = visibleRows(d, s)
    const c = counts(d)
    const selected = d.tasks.find(t => t.id === s.selected)

    const chip = (label: string, color: string) => (
      <Text backgroundColor={color} color="#ffffff">
        {` ${label} `}
      </Text>
    )

    const line = (t: Task, indent: boolean, kids: number, expanded: boolean) => {
      const p = progress(d, t.id)
      const muted = t.status === 'completed' || t.status === 'cancelled'
      return (
        <Box
          key={`row:${t.id}`}
          flexDirection="row"
          flexWrap="wrap"
          alignItems="center"
          gap={1}
          paddingLeft={indent ? 4 : 0}
        >
          {kids > 0 ? (
            <Button key={`tg:${t.id}`} plain onPress={() => toggle(t.id)}>
              {expanded ? '▾' : '▸'}
            </Button>
          ) : (
            <Text dimColor>{indent ? '└' : '•'}</Text>
          )}
          <Button key={`op:${t.id}`} plain onPress={() => patchUi({ selected: t.id === s.selected ? '' : t.id })}>
            <Text dimColor>{t.id}</Text>
            {' '}
            <Text
              weight={t.id === s.selected ? 'bold' : 'regular'}
              dimColor={muted}
              strikethrough={t.status === 'cancelled'}
            >
              {t.title}
            </Text>
          </Button>
          {chip(STATUS_TEXT[t.status], STATUS_COLOR[t.status])}
          {t.labels.map(n => chip(n, colorOf(d, n)))}
          {p.total > 0 && (
            <Text dimColor>
              {p.done}/{p.total}
            </Text>
          )}
        </Box>
      )
    }

    const detail = (t: Task) => {
      const p = progress(d, t.id)
      const parent = d.tasks.find(x => x.id === t.parentId)
      return (
        <Box
          key="detail"
          flexDirection="column"
          gap={1}
          borderStyle="round"
          borderColor="promptBorder"
          padding={1}
        >
          <Box flexDirection="row" justifyContent="space-between" alignItems="center">
            <Text weight="bold" size="heading">
              {t.id} · {t.title}
            </Text>
            <Button key="close" plain onPress={() => patchUi({ selected: '' })}>
              Kapat
            </Button>
          </Box>
          <Select
            key="status"
            label="Durum"
            value={t.status}
            options={STATUSES.map(v => ({ value: v, label: STATUS_TEXT[v] }))}
            onSelect={v => {
              if (isStatus(v)) setStatus(t.id, v)
            }}
          />
          {p.total > 0 && (
            <Progress
              label="İlerleme"
              value={p.done}
              max={p.total}
              valueText={`${p.done}/${p.total}`}
              color={STATUS_COLOR.completed}
            />
          )}
          {parent && (
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text dimColor>Epic:</Text>
              <Button key="parent" plain onPress={() => patchUi({ selected: parent.id })}>
                {parent.id} {parent.title}
              </Button>
            </Box>
          )}
          {t.labels.length > 0 && (
            <Box flexDirection="row" flexWrap="wrap" gap={1}>
              {t.labels.map(n => chip(n, colorOf(d, n)))}
            </Box>
          )}
          <Text>{t.description === '' ? '—' : t.description}</Text>
          {t.note !== '' && <Text color="warning">Not: {t.note}</Text>}
          {t.links.map(l => (
            <Box key={`ln:${l.url}`} flexDirection="row" gap={1}>
              <Text dimColor>{l.kind}</Text>
              <Link href={l.url} label={l.title ?? l.url} />
            </Box>
          ))}
          <Box flexDirection="column">
            {t.history.slice(-6).map(h => (
              <Text dimColor>
                {h.at.slice(5, 16).replace('T', ' ')} · {h.by === 'ai' ? 'AI' : 'sen'} · {h.text}
              </Text>
            ))}
          </Box>
        </Box>
      )
    }

    return (
      <Box flexDirection="column" gap={1}>
        <Box flexDirection="row" flexWrap="wrap" alignItems="center" gap={1}>
          <Text weight="bold">Görevler</Text>
          {STATUSES.filter(v => c[v] > 0).map(v =>
            chip(`${STATUS_TEXT[v]} ${c[v]}`, STATUS_COLOR[v]),
          )}
          <Button key="refresh" plain onPress={() => void sync($)}>
            Yenile
          </Button>
        </Box>
        <Input
          key="q"
          placeholder="Ara: başlık, açıklama, etiket, bağlantı…"
          value={s.query}
          onInput={v => patchUi({ query: v })}
          onSubmit={() => undefined}
        />
        <Box flexDirection="row" flexWrap="wrap" gap={2}>
          <Select
            key="f-status"
            label="Durum"
            value={s.status}
            options={[
              { value: 'all', label: 'Hepsi' },
              ...STATUSES.map(v => ({ value: v, label: STATUS_TEXT[v] })),
            ]}
            onSelect={v => patchUi({ status: v })}
          />
          <Select
            key="f-label"
            label="Etiket"
            value={s.label}
            options={[
              { value: 'all', label: 'Hepsi' },
              ...d.labels.map(l => ({ value: l.name, label: l.name })),
            ]}
            onSelect={v => patchUi({ label: v })}
          />
          {filtering && (
            <Button
              key="clear"
              plain
              onPress={() => patchUi({ query: '', status: 'all', label: 'all' })}
            >
              Filtreyi temizle
            </Button>
          )}
        </Box>
        <Box flexDirection="column" gap={1} overflowY="scroll">
          {rows.length === 0 && (
            <Text dimColor>
              {d.tasks.length === 0
                ? 'Henüz görev yok. AI plan çıkardığında burada görünür.'
                : 'Eşleşen görev yok.'}
            </Text>
          )}
          {rows.map(r => {
            const expanded = filtering || !s.collapsed.includes(r.task.id)
            return (
              <Box key={`g:${r.task.id}`} flexDirection="column">
                {line(r.task, false, r.hasChildren ? r.children.length || 1 : 0, expanded)}
                {expanded && r.children.map(k => line(k, true, 0, false))}
              </Box>
            )
          })}
          {selected && detail(selected)}
        </Box>
      </Box>
    )
  })
}
