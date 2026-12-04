// dsh-session-inherit · 提取器单测（node --test test/）
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  annotatePresetLine,
  assessQuality,
  collectAnchors,
  composeInheritDoc,
  isInheritDoc,
  replaceNextStepSection,
  resolveLang,
  textOfBlocks,
  clip,
  DOC_MARK,
} from '../lib/extract.mjs'
import { markMissingFiles } from '../lib/read.mjs'
import { renderSessionTimeline } from '../lib/session-read.mjs'

const path = 'X:\\work\\demo\\package.json'

/** 一份典型的会话事件流：两轮、含文件/命令/待办/推理块。 */
function sampleEvents() {
  return [
    { type: 'turn/start', seq: 1, time: 1_700_000_000_000, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 1_700_000_001_000, data: { content: [{ type: 'text', text: '帮我把 demo 项目改名' }] } },
    {
      type: 'assistant/message',
      seq: 3,
      time: 1_700_000_002_000,
      data: {
        message: {
          content: [
            { type: 'reasoning', text: '这段推理不应该出现在交接单里' },
            { type: 'text', text: '我先看一下 package.json。' },
          ],
        },
      },
    },
    { type: 'tool/call', seq: 4, time: 1_700_000_003_000, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ path }) } },
    { type: 'tool/call', seq: 5, time: 1_700_000_004_000, data: { callId: 'c2', name: 'pwsh', arguments: JSON.stringify({ command: 'node -v' }) } },
    {
      type: 'tool/call',
      seq: 6,
      time: 1_700_000_005_000,
      data: {
        callId: 'c3',
        name: 'todo_write',
        arguments: JSON.stringify({
          todos: [
            { content: '改 package.json 的 name', status: 'pending' },
            { content: '跑一次测试', status: 'completed' },
          ],
        }),
      },
    },
    { type: 'turn/start', seq: 7, time: 1_700_000_006_000, data: { turn: 2 } },
    { type: 'user/message', seq: 8, time: 1_700_000_007_000, data: { content: [{ type: 'text', text: '继续，先别动版本号' }] } },
    { type: 'assistant/message', seq: 9, time: 1_700_000_008_000, data: { message: { content: [{ type: 'text', text: '好，我保持版本号不变。' }] } } },
  ]
}

test('textOfBlocks 只取 text 块', () => {
  assert.equal(textOfBlocks([{ type: 'text', text: 'a' }, { type: 'reasoning', text: 'b' }, { type: 'text', text: 'c' }]), 'a\nc')
  assert.equal(textOfBlocks(undefined), '')
})

test('isInheritDoc 识别交接单首行', () => {
  assert.equal(isInheritDoc(`${DOC_MARK}\n\n内容`), true)
  assert.equal(isInheritDoc('   ' + DOC_MARK + ' x'), true)
  assert.equal(isInheritDoc('普通用户消息'), false)
})

test('collectAnchors 提取任务、轮次、文件、命令与待办', () => {
  const anchors = collectAnchors(sampleEvents())
  assert.equal(anchors.turns, 2)
  assert.equal(anchors.eventCount, 9)
  assert.match(anchors.firstUser.text, /改名/)
  assert.equal(anchors.recentUsers.length, 2)
  assert.equal(anchors.recentUsers[1].text, '继续，先别动版本号')
  assert.equal(anchors.recentUsers[1].turn, 2)
  assert.deepEqual(anchors.files.map((f) => f.path), [path])
  assert.deepEqual(anchors.commands.map((c) => c.command), ['node -v'])
  assert.equal(anchors.todos.length, 2)
  assert.equal(anchors.todos[0].content, '改 package.json 的 name')
  assert.equal(anchors.lastAssistant.text, '好，我保持版本号不变。')
  assert.equal(anchors.inheritedCount, 0)
})

test('collectAnchors 不把交接单本身当成用户消息', () => {
  const events = [
    { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: `${DOC_MARK}\n\n旧交接单` }] } },
    { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '真正的话' }] } },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.inheritedCount, 1)
  assert.equal(anchors.recentUsers.length, 1)
  assert.equal(anchors.recentUsers[0].text, '真正的话')
  assert.equal(anchors.firstUser.text, '真正的话')
})

test('collectAnchors 的 recentUsers 只保留最后 N 条', () => {
  const events = []
  for (let i = 1; i <= 10; i += 1) {
    events.push({ type: 'user/message', seq: i, time: i, data: { content: [{ type: 'text', text: `第 ${i} 条` }] } })
  }
  const anchors = collectAnchors(events, { recentUsers: 3 })
  assert.equal(anchors.recentUsers.length, 3)
  assert.equal(anchors.recentUsers[0].text, '第 8 条')
  assert.equal(anchors.firstUser.text, '第 1 条')
})

test('collectAnchors 忽略 URL，不把它当文件路径', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c', name: 'fetch', arguments: JSON.stringify({ url: 'https://example.com/a/b.json' }) } },
  ]
  assert.deepEqual(collectAnchors(events).files, [])
})

test('composeInheritDoc 带出具体锚点且不含推理文本', () => {
  const annotations = collectAnchors(sampleEvents())
  const doc = composeInheritDoc({ sessionId: 'session-abc', title: '示例会话', cwd: 'X:\\work\\demo' }, annotations, { nextStep: '改完跑一次 npm test' })
  assert.ok(doc.startsWith(DOC_MARK))
  assert.match(doc, /不要复述本单/)
  assert.match(doc, /## 任务目标/)
  assert.match(doc, /改名/)
  assert.match(doc, /## 读过的文件/)
  assert.ok(doc.includes(path))
  assert.match(doc, /node -v/)
  assert.match(doc, /改 package\.json 的 name/)
  assert.match(doc, /改完跑一次 npm test/)
  assert.ok(!doc.includes('这段推理不应该出现'), '推理块不得进入交接单')
  assert.match(doc, /X:\\work\\demo/)
})

test('collectAnchors 只认 source.kind === user 的用户消息', () => {
  const events = [
    { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: '真正的话' }], source: { kind: 'user' } } },
    { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '<system-reminder> 注入的规矩' }], source: { kind: 'agent-instructions' } } },
    { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: 'Current runtime context.' }], source: { kind: 'runtime-context' } } },
    { type: 'user/message', seq: 4, time: 4, data: { content: [{ type: 'text', text: '[MEMO] 提示' }], source: { kind: 'memo-provider' } } },
    { type: 'user/message', seq: 5, time: 5, data: { content: [{ type: 'text', text: 'Time sampled while preparing turn 1' }], source: { kind: 'time-context' } } },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.recentUsers.length, 1)
  assert.equal(anchors.recentUsers[0].text, '真正的话')
  assert.ok(!JSON.stringify(anchors).includes('system-reminder'))
})

test('collectAnchors 过滤单段 POSIX 噪音与运行时路径', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ path: '/m.size' }) } },
    { type: 'tool/call', seq: 2, time: 2, data: { callId: 'c2', name: 'read', arguments: JSON.stringify({ path: '/EnemyGrunt.cs' }) } },
    { type: 'tool/call', seq: 3, time: 3, data: { callId: 'c3', name: 'read', arguments: JSON.stringify({ path: '/Scripts/Enemies/EnemyGrunt.cs' }) } },
    {
      type: 'tool/call',
      seq: 4,
      time: 4,
      data: {
        callId: 'c4',
        name: 'pwsh',
        arguments: JSON.stringify({ command: '"X:\\tools\\dsh-runtimes\\dsh-primary-runtime\\dependencies\\python\\python.exe" -V' }),
      },
    },
  ]
  const paths = collectAnchors(events).files.map((f) => f.path)
  assert.deepEqual(paths, ['/Scripts/Enemies/EnemyGrunt.cs'])
})

test('collectAnchors 保留含空格的 Windows 项目路径', () => {
  const full = 'X:\\work\\My Project Name\\Assets\\Art\\Characters\\Player\\CHR_Warrior_Idle_Front.png'
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c', name: 'read', arguments: JSON.stringify({ path: full }) } },
  ]
  const files = collectAnchors(events).files
  assert.equal(files.length, 1)
  assert.equal(files[0].path, full)
  assert.equal(files[0].absolute, true)
})

test('composeInheritDoc 把绝对路径与相对引用分开列', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ path: 'X:\\work\\demo\\a.py' }) } },
    { type: 'tool/call', seq: 2, time: 2, data: { callId: 'c2', name: 'read', arguments: JSON.stringify({ path: '/art-ai/verify_round2.py' }) } },
  ]
  const doc = composeInheritDoc({ sessionId: 'session-x' }, collectAnchors(events), {})
  assert.match(doc, /## 读过的文件/)
  assert.ok(doc.includes('X:\\work\\demo\\a.py'))
  assert.match(doc, /## 项目内相对引用/)
  assert.ok(doc.includes('/art-ai/verify_round2.py'))
})

test('章节标题不带序号（回归：UI 与 README 曾写死「## 7. 下一步」而实际是「## 8.」）', () => {
  const doc = composeInheritDoc({ sessionId: 'session-x' }, collectAnchors(sampleEvents()), { nextStep: '做 A' })
  assert.match(doc, /^## 下一步$/m)
  assert.match(doc, /^## 任务目标$/m)
  assert.ok(!/^## \d+\./m.test(doc), '章节标题不应带序号')
})

test('collectAnchors 区分「改过的文件」与「读过的文件」', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 10, data: { callId: 'c1', name: 'read', arguments: JSON.stringify({ file_path: 'X:\\p\\read-only.cs' }) } },
    { type: 'tool/call', seq: 2, time: 20, data: { callId: 'c2', name: 'edit', arguments: JSON.stringify({ file_path: 'X:\\p\\edited.cs', old_string: 'a', new_string: 'b' }) } },
    { type: 'tool/call', seq: 3, time: 30, data: { callId: 'c3', name: 'write', arguments: JSON.stringify({ file_path: 'X:\\p\\written.md', content: '正文' }) } },
  ]
  const anchors = collectAnchors(events)
  assert.deepEqual(anchors.edited.map((f) => f.path).sort(), ['X:\\p\\edited.cs', 'X:\\p\\written.md'])
  assert.deepEqual(anchors.read.map((f) => f.path), ['X:\\p\\read-only.cs'])

  const doc = composeInheritDoc({ sessionId: 'session-x' }, anchors, {})
  assert.match(doc, /## 改过的文件/)
  assert.match(doc, /## 读过的文件/)
  assert.ok(doc.indexOf('edited.cs') < doc.indexOf('read-only.cs'), '「改过的文件」应排在「读过的文件」之前')
})

test('write 正文里提到的路径算「文中提到」，不算「改过的文件」', () => {
  const events = [
    {
      type: 'tool/call',
      seq: 1,
      time: 10,
      data: {
        callId: 'c1',
        name: 'write',
        arguments: JSON.stringify({
          file_path: 'X:\\p\\README.md',
          content: '参见 X:\\p\\其他\\旧文件.cs，以及 X:\\p\\其他\\另一个.cs',
        }),
      },
    },
  ]
  const anchors = collectAnchors(events)
  assert.deepEqual(anchors.edited.map((f) => f.path), ['X:\\p\\README.md'])
  assert.deepEqual(anchors.mentioned.map((f) => f.path).sort(), ['X:\\p\\其他\\另一个.cs', 'X:\\p\\其他\\旧文件.cs'])

  const doc = composeInheritDoc({ sessionId: 'session-x' }, anchors, {})
  assert.match(doc, /## 文中提到的路径/)
  // 三个路径都要出现，但只有 README 在「改过的文件」那一节里。
  const editedSection = doc.slice(doc.indexOf('## 改过的文件'), doc.indexOf('## 文中提到的路径'))
  assert.ok(editedSection.includes('README.md'))
  assert.ok(!editedSection.includes('旧文件.cs'))
})

test('collectAnchors 收集 tool/result 的失败现场并映射回工具名', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 10, data: { callId: 'call_a', name: 'edit', arguments: JSON.stringify({ file_path: 'X:\\p\\a.cs' }) } },
    {
      type: 'tool/result',
      seq: 2,
      time: 11,
      data: {
        turn: 1,
        step: 2,
        message: {
          role: 'tool',
          toolCallId: 'call_a',
          isError: true,
          content: [{ type: 'text', text: 'Error: cannot write "X:\\p\\a.cs": file changed since it was read — re-read the file, then retry' }],
        },
        error: { name: 'FsError', code: 'FS_STALE_VERSION' },
      },
    },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.failures.length, 1)
  assert.equal(anchors.failures[0].tool, 'edit')
  assert.equal(anchors.failures[0].code, 'FS_STALE_VERSION')
  assert.equal(anchors.failures[0].turn, 1, '失败要带轮次，否则分不清哪些是陈年旧账')
  assert.match(anchors.failures[0].text, /file changed since it was read/)
  assert.ok(!anchors.failures[0].text.startsWith('Error:'), '开头的 Error: 前缀应被剥掉')

  const doc = composeInheritDoc({ sessionId: 'session-x' }, anchors, {})
  assert.match(doc, /## 最近失败/)
  assert.match(doc, /\(t1\) `edit` FS_STALE_VERSION/)
})

test('replaceNextStepSection 把独立填写的下一步写进交接单', () => {
  const doc = '📋 会话继承单\n\n## 任务目标\n做 A\n\n## 下一步\n_（未指定：先问我一句要做什么，不要自行展开）_\n'
  const out = replaceNextStepSection(doc, '读 X:\\work\\a.cs，把 parse 的分支补上')
  assert.match(out, /## 下一步\n读 X:\\work\\a\.cs，把 parse 的分支补上/)
  assert.ok(!out.includes('先问我一句要做什么'), '旧的占位文本必须被替换掉')
  assert.match(out, /## 任务目标\n做 A/, '其他章节不受影响')

  // 空值原样返回（没填就不动）
  assert.equal(replaceNextStepSection(doc, '   '), doc)
  assert.equal(replaceNextStepSection(doc, ''), doc)

  // 没有「## 下一步」节时补一节
  const bare = '📋 会话继承单\n\n## 任务目标\n做 A\n'
  assert.match(replaceNextStepSection(bare, '做 B'), /## 下一步\n做 B/)

  // 不能把后面的章节吞掉
  const withTail = '## 下一步\n旧内容\n\n## 源会话最后一次回复\n保留我\n'
  const tailed = replaceNextStepSection(withTail, '新内容')
  assert.match(tailed, /## 下一步\n新内容/)
  assert.ok(!tailed.includes('旧内容'))
  assert.match(tailed, /## 源会话最后一次回复\n保留我/)
})

test('collectAnchors 丢掉成功的 tool/result 与用户主动打断', () => {
  const ok = { type: 'tool/result', seq: 1, time: 1, data: { message: { toolCallId: 'c1', isError: false, content: [{ type: 'text', text: '一切正常' }] } } }
  const aborted = {
    type: 'tool/result',
    seq: 2,
    time: 2,
    data: {
      message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'Error: tool call aborted' }] },
      error: { name: 'AbortError', code: 'ABORTED' },
    },
  }
  const anchors = collectAnchors([ok, aborted])
  assert.deepEqual(anchors.failures, [])
})

test('collectAnchors 统计 compaction 次数', () => {
  const events = [
    { type: 'compaction/start', seq: 1, time: 1, data: {} },
    { type: 'compaction/end', seq: 2, time: 2, data: {} },
    { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: '继续' }], source: { kind: 'user' } } },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.compactions, 1)
  assert.match(composeInheritDoc({ sessionId: 'session-x' }, anchors, {}), /做过 1 次上下文压缩/)
})

test('已不存在的文件被标注', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c1', name: 'edit', arguments: JSON.stringify({ file_path: 'X:\\gone\\a.cs' }) } },
  ]
  const anchors = collectAnchors(events)
  anchors.edited[0].missing = true
  const doc = composeInheritDoc({ sessionId: 'session-x' }, anchors, {})
  assert.match(doc, /已不存在/)
})

test('超长交接单按优先级丢弃整节，绝不切掉「下一步」', () => {
  const events = []
  // 16 个「改过的文件」+ 8 个「读过的文件」：路径都很长，这是最大也最不该丢的节。
  for (let i = 1; i <= 16; i += 1) {
    events.push({
      type: 'tool/call',
      seq: i,
      time: 100 + i,
      data: { callId: `e${i}`, name: 'edit', arguments: JSON.stringify({ file_path: `X:\\p\\${'改'.repeat(240)}\\edited${i}.cs`, old_string: 'a', new_string: 'b' }) },
    })
  }
  for (let i = 1; i <= 8; i += 1) {
    events.push({
      type: 'tool/call',
      seq: 20 + i,
      time: 200 + i,
      data: { callId: `r${i}`, name: 'read', arguments: JSON.stringify({ path: `X:\\p\\${'读'.repeat(240)}\\read${i}.cs` }) },
    })
  }
  // 一条 write，content 正文里塞满长路径 → 落进「文中提到的路径」（整节丢弃时第一个被丢）。
  events.push({
    type: 'tool/call',
    seq: 40,
    time: 400,
    data: {
      callId: 'w1',
      name: 'write',
      arguments: JSON.stringify({
        file_path: 'X:\\p\\out.md',
        content: Array.from({ length: 24 }, (_, i) => `X:\\p\\${'提'.repeat(240)}\\m${i}.cs`).join('\n'),
      }),
    },
  })
  for (let i = 1; i <= 5; i += 1) {
    events.push({
      type: 'tool/call',
      seq: 50 + i,
      time: 500 + i,
      data: { callId: `p${i}`, name: 'pwsh', arguments: JSON.stringify({ command: `echo ${'命'.repeat(300)}` }) },
    })
  }
  events.push({
    type: 'tool/call',
    seq: 60,
    time: 600,
    data: {
      callId: 't1',
      name: 'todo_write',
      arguments: JSON.stringify({
        todos: Array.from({ length: 20 }, (_, i) => ({ content: `待办 ${i} ${'办'.repeat(150)}`, status: 'pending' })),
      }),
    },
  })
  events.push({
    type: 'assistant/message',
    seq: 70,
    time: 700,
    data: { message: { content: [{ type: 'text', text: '回'.repeat(2000) }] } },
  })
  for (let i = 1; i <= 6; i += 1) {
    events.push({
      type: 'user/message',
      seq: 80 + i,
      time: 800 + i,
      data: { content: [{ type: 'text', text: `指令 ${i} ${'令'.repeat(600)}` }], source: { kind: 'user' } },
    })
  }

  const anchors = collectAnchors(events)
  const nextStep = '第一步：读 X:\\p\\out.md'
  const doc = composeInheritDoc({ sessionId: 'session-x' }, anchors, { nextStep })
  assert.ok(doc.length <= 14000, `交接单不应超过上限，实际 ${doc.length}`)
  // 这一节存在就说明整节丢弃根本没发生（也就是下面这份数据不够长，测试失去意义）。
  assert.ok(!doc.includes('## 文中提到的路径'), '超长时应先丢掉「文中提到的路径」')
  assert.match(doc, /第一步：读 X:\\p\\out\.md/, '「下一步」必须完整保留')
  assert.match(doc, /## 任务目标/, '「任务目标」必须保留')
})

test('composeInheritDoc 的下一步为空时要求先问一句', () => {
  const doc = composeInheritDoc({ sessionId: 'session-x' }, collectAnchors([]), {})
  assert.match(doc, /先问我一句要做什么/)
})

test('clip 折叠超长文本', () => {
  const out = clip('x'.repeat(50), 10)
  assert.equal(out.length, 10)
  assert.ok(out.endsWith('…'))
})

// 回归：路径最后一段本身含空格时（如 `X:\work\My Project Name`），WIN_PATH 的末段
// 不允许空白，会把它截断成 `X:\work\My Project`（真实会话里这类残留出现过 42 次）。
test('引号内「最后一段含空格」的路径不被截断', () => {
  const events = [
    {
      type: 'tool/call',
      seq: 1,
      time: 1,
      data: {
        callId: 'c1',
        name: 'pwsh',
        arguments: JSON.stringify({ command: "Push-Location 'X:\\work\\My Project Name'\nGet-Location" }),
      },
    },
  ]
  assert.deepEqual(
    collectAnchors(events).files.map((f) => f.path),
    ['X:\\work\\My Project Name'],
  )
})

test('结构化参数里的完整路径不被截断（含空格末段的目录）', () => {
  const events = [
    {
      type: 'tool/call',
      seq: 1,
      time: 1,
      data: { callId: 'c1', name: 'grep', arguments: JSON.stringify({ path: 'X:\\work\\My Project Name', pattern: 'x' }) },
    },
  ]
  const anchors = collectAnchors(events)
  assert.deepEqual(anchors.read.map((f) => f.path), ['X:\\work\\My Project Name'])
  assert.deepEqual(anchors.files.map((f) => f.path), ['X:\\work\\My Project Name'])
})

test('空格拼起来的多个路径不会被当成一个', () => {
  const events = [
    {
      type: 'tool/call',
      seq: 1,
      time: 1,
      data: { callId: 'c1', name: 'pwsh', arguments: JSON.stringify({ command: 'copy X:\\p\\a.cs X:\\p\\b.cs' }) },
    },
  ]
  assert.deepEqual(collectAnchors(events).files.map((f) => f.path).sort(), ['X:\\p\\a.cs', 'X:\\p\\b.cs'])
})

test('过滤自动审查被中断这类噪音失败，并按文本去重', () => {
  const same = 'The tool call was interrupted after it was recorded, but no result was durably recorded.'
  const events = [
    {
      type: 'tool/result',
      seq: 1,
      time: 1,
      data: {
        message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: 'Error: cannot write "X:\\p\\a.cs": file changed since it was read' }] },
        error: { name: 'FsError', code: 'FS_STALE_VERSION' },
      },
    },
    {
      type: 'tool/result',
      seq: 2,
      time: 2,
      data: {
        message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: same }] },
        error: { name: 'ToolError', code: 'TOOL_OUTCOME_UNKNOWN' },
      },
    },
    {
      type: 'tool/result',
      seq: 3,
      time: 3,
      data: {
        message: { toolCallId: 'c3', isError: true, content: [{ type: 'text', text: same }] },
        error: { name: 'ToolError', code: 'TOOL_OUTCOME_UNKNOWN' },
      },
    },
    {
      type: 'tool/result',
      seq: 4,
      time: 4,
      data: {
        message: { toolCallId: 'c4', isError: true, content: [{ type: 'text', text: 'Auto review of tool "read_image" failed; its body was not executed: auto-review: reviewer ended with aborted ABORTED' }] },
      },
    },
  ]
  const failures = collectAnchors(events).failures
  assert.equal(failures.length, 2, '两条同文本应合成一条，auto-review 那条应被丢掉')
  assert.equal(failures[0].code, 'FS_STALE_VERSION')
  assert.equal(failures[1].code, 'TOOL_OUTCOME_UNKNOWN')
})

// 交接单是注入到新会话里的正文：英文界面下生成中文交接单，新会话的模型和用户
// 读到的都是外语。所以正文语言跟随客户端，而不是跟插件 UI 走。
test('lang=en 时交接单正文为英文', () => {
  const anchors = collectAnchors(sampleEvents())
  const doc = composeInheritDoc(
    { sessionId: 'session-x', cwd: 'X:\\work\\demo' },
    anchors,
    { lang: 'en', nextStep: 'run npm test once' },
  )
  assert.ok(doc.startsWith('📋 Session handoff'), '首行标记应换成英文')
  assert.match(doc, /^## Task$/m)
  assert.match(doc, /^## Recent user instructions \(oldest first\)$/m)
  assert.match(doc, /^## Next step$/m)
  assert.match(doc, /run npm test once/)
  assert.match(doc, /Working directory: `X:\\work\\demo`/)
  assert.ok(!doc.includes('任务目标'), '英文交接单里不该出现中文章节标题')
  assert.ok(!doc.includes('不要复述本单'), '英文交接单里不该出现中文执行规则')
  assert.ok(!doc.includes('未指定'), '英文交接单里不该出现中文占位文本')
})

test('resolveLang 只认 en，其余一律回落 zh', () => {
  assert.equal(resolveLang('en'), 'en')
  assert.equal(resolveLang('en-US'), 'en')
  assert.equal(resolveLang('zh-CN'), 'zh')
  assert.equal(resolveLang('ja'), 'zh')
  assert.equal(resolveLang(''), 'zh')
  assert.equal(resolveLang(undefined), 'zh')
})

test('isInheritDoc 同时识别中英文交接单（防套娃不能漏一种）', () => {
  assert.equal(isInheritDoc('📋 会话继承单\n\n内容'), true)
  assert.equal(isInheritDoc('  📋 Session handoff\n\ncontent'), true)
  assert.equal(isInheritDoc('普通用户消息'), false)
})

test('replaceNextStepSection 认得英文交接单的 Next step 节', () => {
  const doc = '📋 Session handoff\n\n## Task\nA\n\n## Next step\n_(unspecified)_\n'
  const out = replaceNextStepSection(doc, 'run the tests')
  assert.match(out, /## Next step\nrun the tests/)
  assert.ok(!out.includes('_(unspecified)_'))
  assert.match(out, /## Task\nA/)
})

// 自定义预设**不一定**改会话 header 的 agentPreset（那里可能永远是 standard），
// 真正生效的预设记在宿主的 session-bindings.json 里。页脚只写一个「预设」字段，
// 值取真正生效的那个——写两行（standard + 绑定）新会话读着自相矛盾。
test('交接单页脚只写当前生效的预设', () => {
  const anchors = collectAnchors([])
  const doc = composeInheritDoc({
    sessionId: 'session-x',
    cwd: 'X:\\work\\demo',
    model: 'p/m',
    agentPreset: 'standard',
    boundPreset: 'preset-demo-0001',
  }, anchors, {})
  // 有绑定时写绑定值，而不是 header 里的 standard。
  assert.match(doc, /预设：preset-demo-0001/)
  assert.ok(!doc.includes('预设：standard'), '有绑定时不该再写 header 的 standard')

  // 没有绑定时回落到 header 的值。
  const plain = composeInheritDoc({ sessionId: 'session-x', cwd: 'X:\\work\\demo', agentPreset: 'standard' }, anchors, {})
  assert.match(plain, /预设：standard/)

  // 英文版同样。
  const en = composeInheritDoc({
    sessionId: 'session-x',
    cwd: 'X:\\work\\demo',
    agentPreset: 'standard',
    boundPreset: 'preset-demo-0001',
  }, anchors, { lang: 'en' })
  assert.match(en, /Preset: preset-demo-0001/)
})

// 页脚那句「预设」必须写成**事实**：preview 发生在用户勾选之前，只有 commit
// 拿到挂载结果后才谈得上如实。上一版页脚写的是"打算继承"，而它依赖的那个接口
// 根本不切换 DSH 预设——于是出现了"交接单说绑了、新会话却没有人物人格"。
test('annotatePresetLine 按实际结果把页脚写成事实', () => {
  const doc = '---\n工作目录：`X:\\work\\demo` · 预设：preset-demo-0001\n> 页脚\n'

  const inherited = annotatePresetLine(doc, { inheritPreset: true, mounted: true })
  assert.match(inherited, /预设：preset-demo-0001 → 新会话已继承该预设/)

  assert.match(annotatePresetLine(doc, { inheritPreset: false, mounted: false }), /本次未继承/)
  assert.match(annotatePresetLine(doc, { inheritPreset: true, mounted: false }), /挂载失败/)

  // 幂等：同一份 doc 重复调用不会把后缀叠起来。
  assert.equal(annotatePresetLine(inherited, { inheritPreset: true, mounted: true }), inherited)

  // 页脚里根本没有「预设」字段（连 header 的预设都没有）：不该凭空多出一句话。
  const plain = '---\n工作目录：`X:\\work\\demo`\n'
  assert.equal(annotatePresetLine(plain, { inheritPreset: true, mounted: true }), plain)

  // 英文交接单同样认。
  const en = annotatePresetLine('---\nWorking directory: `X:\\work\\demo` · Preset: preset-demo-0001\n', { lang: 'en', inheritPreset: true, mounted: true })
  assert.match(en, /inherited by the new session/)
})

// ── 0.6.2：提取质量批次 ────────────────────────────────────────────────────

test('lastTurn 读最后一条 turn/end，并区分「仍在进行中」', () => {
  const start = [{ type: 'turn/start', seq: 1, time: 1, data: { turn: 3 } }]
  const end = (kind, extra = {}) => ({ type: 'turn/end', seq: 2, time: 2, data: { turn: 3, reason: { kind, ...extra } } })

  assert.deepEqual(collectAnchors([...start, end('completed')]).lastTurn, { state: 'completed', turn: 3, cause: '' })
  assert.deepEqual(
    collectAnchors([...start, end('aborted', { reason: { kind: 'user' } })]).lastTurn,
    { state: 'aborted', turn: 3, cause: 'user' },
  )
  assert.equal(collectAnchors([...start, end('error', { error: { code: 'TRANSPORT' } })]).lastTurn.state, 'error')
  // 只有 turn/start 没有 turn/end：live 源会话读出来就是这样，必须区别于"正常结束"。
  assert.deepEqual(collectAnchors(start).lastTurn, { state: 'open', turn: 3, cause: '' })
})

test('首条是寒暄时任务目标取后面那条正式需求', () => {
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '你好' }] } },
    { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: '帮我把 demo 的武器贴图批量重命名并更新 meta 文件' }] } },
  ]
  const anchors = collectAnchors(events)
  assert.match(anchors.task.text, /武器贴图/)
  assert.equal(anchors.task.weak, false)
})

test('全是短寒暄时回退第一条，并如实标注偏弱', () => {
  const events = [{ type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: '在吗' }] } }]
  const anchors = collectAnchors(events)
  assert.equal(anchors.task.text, '在吗')
  assert.equal(anchors.task.weak, true)
  const doc = composeInheritDoc({ sessionId: 'session-x', cwd: 'X:\\p' }, anchors, {})
  assert.match(doc, /任务陈述可能偏弱/)
})

test('markMissingFiles 只对可信来源判存在性', () => {
  const anchors = {
    edited: [],
    read: [],
    mentioned: [
      { path: 'X:\\p\\a.cs', source: 'regex', absolute: true },
      { path: 'X:\\p\\b.cs', source: 'quoted', absolute: true },
    ],
  }
  markMissingFiles(anchors)
  assert.equal(anchors.mentioned[0].missing, undefined, '正则扫出的路径可能只是截断版，不能判存在性')
  assert.equal(anchors.mentioned[1].missing, true, '引号包裹的完整路径照判')
})

test('挑最近的单行验证命令，并从「最近执行的命令」里去掉重复', () => {
  const events = [
    { type: 'tool/call', seq: 1, time: 1, data: { callId: 'c1', name: 'pwsh', arguments: JSON.stringify({ command: 'npm test' }) } },
    { type: 'tool/call', seq: 2, time: 2, data: { callId: 'c2', name: 'pwsh', arguments: JSON.stringify({ command: '$p=1\nif($p){run}' }) } },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.verifyCommand, 'npm test', '多行脚本不能当「建议先验证」')
  const doc = composeInheritDoc({ sessionId: 'session-x', cwd: 'X:\\p' }, anchors, {})
  assert.match(doc, /建议先验证/)
  // 同一命令不该在「最近执行的命令」里再出现一次
  assert.equal((doc.match(/npm test/g) ?? []).length, 1)
})

test('图片与文件附件进入交接单，名字从 attachment 里取', () => {
  const events = [{
    type: 'user/message',
    seq: 1,
    time: 1,
    data: {
      content: [
        { type: 'text', text: '看这张图' },
        { type: 'image', attachment: { attachmentId: 'sha256:x', mediaType: 'image/png', width: 1920, height: 1080, bytes: 329_650, name: 'image.png' } },
        { type: 'file', attachment: { attachmentId: 'sha256:y', name: '报告.docx', bytes: 18_422 } },
      ],
    },
  }]
  const anchors = collectAnchors(events)
  assert.equal(anchors.attachments.length, 2)
  assert.equal(anchors.attachments[0].kind, 'image')
  assert.equal(anchors.attachments[0].name, 'image.png')
  assert.equal(anchors.attachments[1].name, '报告.docx')
  const doc = composeInheritDoc({ sessionId: 'session-x', cwd: 'X:\\p' }, anchors, {})
  assert.match(doc, /附件/)
  assert.match(doc, /报告\.docx/)
})

test('链式继承时任务目标取自上一份交接单', () => {
  const oldDoc = `${DOC_MARK}\n\n## 任务目标\n把 demo 的武器贴图修好并重新打包\n\n## 下一步\n跑 npm test`
  const events = [
    { type: 'user/message', seq: 1, time: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: oldDoc }] } },
    { type: 'user/message', seq: 2, time: 2, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '继续之前那件事' }] } },
  ]
  const anchors = collectAnchors(events)
  assert.equal(anchors.inheritedCount, 1)
  const doc = composeInheritDoc({ sessionId: 'session-x', cwd: 'X:\\p' }, anchors, {})
  assert.match(doc, /继承链：这是第 1 次继承/)
  assert.match(doc, /把 demo 的武器贴图修好并重新打包/)
  assert.match(doc, /继续之前那件事/)
})

// ── 0.7.x：配置面 / 推理强度 / timeline ───────────────────────────────────

test('sections 开关能关掉低信息量章节', () => {
  const anchors = collectAnchors(sampleEvents())
  const source = { sessionId: 'session-x', cwd: 'X:\\p' }
  const full = composeInheritDoc(source, anchors, {})
  const trimmed = composeInheritDoc(source, anchors, {
    sections: { readFiles: false, mentioned: false, relativeRefs: false, commands: false },
  })
  assert.ok(trimmed.length < full.length, '关掉章节应当更短')
  assert.match(full, /## 最近执行的命令/)
  assert.doesNotMatch(trimmed, /## 最近执行的命令/)
  assert.doesNotMatch(trimmed, /## 读过的文件/)
  // 高价值章节不受影响
  assert.match(trimmed, /## 任务目标/)
})

test('推理强度写进页脚（只披露，不改新会话）', () => {
  const anchors = collectAnchors(sampleEvents())
  const doc = composeInheritDoc({
    sessionId: 'session-x',
    cwd: 'X:\\p',
    model: 'p/m',
    reasoningEffort: 'high',
  }, anchors, {})
  assert.match(doc, /推理强度：high/)
})

test('timeline 从头按序，且支持 offset 翻页', () => {
  const events = [
    { type: 'user/message', seq: 1, time: 1, data: { content: [{ type: 'text', text: '第一条' }] } },
    { type: 'assistant/message', seq: 2, time: 2, data: { message: { content: [{ type: 'text', text: '第二条' }] } } },
    { type: 'user/message', seq: 3, time: 3, data: { content: [{ type: 'text', text: '第三条' }] } },
  ]
  const page1 = renderSessionTimeline('session-x', {}, events, { limit: 2, offset: 0 })
  const page2 = renderSessionTimeline('session-x', {}, events, { limit: 2, offset: 2 })
  assert.match(page1, /第一条/)
  assert.match(page1, /第二条/)
  assert.doesNotMatch(page1, /第三条/)
  assert.match(page2, /第三条/)
  assert.doesNotMatch(page2, /第一条/)
  // 英文界面下文案跟语言走
  assert.match(renderSessionTimeline('session-x', {}, events, { limit: 1 }, 'en'), /Timeline of session/)
})

test('assessQuality 把"只有一个角色名"的会话判为 thin', () => {
  const events = [
    { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } },
    { type: 'user/message', seq: 2, time: 2, data: { content: [{ type: 'text', text: '屠冥' }] } },
  ]
  const quality = assessQuality(collectAnchors(events))
  assert.equal(quality.score, 'thin')
  assert.ok(quality.reasons.includes('weak-task'))
  assert.ok(quality.reasons.includes('no-concrete'))
  assert.ok(quality.reasons.includes('no-paths'))
})

test('assessQuality 对正常工程会话判为 ok', () => {
  const quality = assessQuality(collectAnchors(sampleEvents()))
  assert.equal(quality.score, 'ok')
})



function sourceAttachment(seq, pathLine, ...ids) {
  return {
    type: 'user/message', seq, time: seq,
    data: { source: { kind: 'user' }, content: [
      { type: 'text', text: pathLine },
      ...ids.map((attachmentId) => ({
        type: 'image',
        attachment: { name: 'same.png', bytes: 1024, mediaType: 'image/png', attachmentId, data: 'MOCK_IMAGE_BYTES' },
      })),
    ] },
  }
}

test('同名同大小但不同 ID 的图片保留各自显式路径；不暴露 ID 或图片内容', () => {
  const anchors = collectAnchors([
    sourceAttachment(1, '附件路径：`art\\第一张 图.png`', 'private-fixture-1'),
    sourceAttachment(2, 'Attachment path: another/same.png', 'private-fixture-2'),
    sourceAttachment(3, '再看第一张', 'private-fixture-1'),
  ])
  assert.equal(anchors.attachments.length, 2)
  assert.deepEqual(anchors.attachments.map(a => a.projectPath).sort(), ['another/same.png', 'art/第一张 图.png'])
  assert.doesNotMatch(JSON.stringify(anchors.attachments), /private-fixture|MOCK_IMAGE_BYTES/)
  const doc = composeInheritDoc({ sessionId: 'fixture' }, anchors)
  assert.match(doc, /用户提供的项目路径（未核验）：`art\/第一张 图\.png`/)
})

test('没有证据、多个附件、路径冲突或不安全路径时不认领原图', () => {
  const variants = [
    [sourceAttachment(1, '请看图', 'x'), sourceAttachment(2, 'Attachment path: a/same.png')],
    [sourceAttachment(1, 'Attachment path: a/same.png', 'x', 'y')],
    [sourceAttachment(1, 'Attachment path: a/same.png', 'x'), sourceAttachment(2, '附件路径: b/same.png', 'x')],
    ...['../other.png', 'a/../other.png', '/tmp/same.png', 'X:\\outside\\same.png', '\\\\server\\same.png', 'https://example.com/same.png'].map(
      path => [sourceAttachment(1, 'Attachment path: '+path, 'x')],
    ),
    [sourceAttachment(1, 'Attachment path: a.png\nAttachment path: b.png', 'x')],
  ]
  for (const events of variants) {
    const anchors = collectAnchors(events)
    assert.ok(anchors.attachments.length > 0)
    assert.ok(anchors.attachments.every(item => item.projectPath === undefined))
    const doc = composeInheritDoc({ sessionId: 'fixture' }, anchors, { lang: 'en' })
    assert.match(doc, /no usable path recorded/)
  }
})

test('老日志不带附件 ID，同名同大小也不合并', () => {
  const anchors = collectAnchors([sourceAttachment(1, '看图', undefined), sourceAttachment(2, '换一张图', undefined)])
  assert.equal(anchors.attachments.length, 2)
  assert.ok(anchors.attachments.every(item => item.projectPath === undefined))
})
