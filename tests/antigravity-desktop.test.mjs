import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  antigravityAccountKey,
  runDesktopTurn,
  respondDesktopInteraction,
  stopWatchingDesktopCallbacks,
  isDesktopCascadeActive,
  extractBackgroundTasksFromSteps,
  readDesktopBackgroundTasks,
  readDesktopActiveCascades,
  attachDesktopWatcher,
  parseAgPlanSteps
} from '../desktop/antigravity-desktop.mjs'

test('waits for swarm / notFullyIdle completion and does not block on lingering RUNNING background steps', async () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oh-ag-')))
  const projectId = 'proj-1'
  const cascadeId = 'cas-1'
  let sentMsgId = ''
  let poll = 0
  const texts = []
  const logs = []

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: projectId,
          projectResources: { resources: [{ folderUri: pathToFileURL(cwd).href }] }
        }]
      }
    }
    if (method === 'StartCascade') return { cascadeId }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      poll++
      if (poll === 1) {
        return {
          trajectorySummaries: {
            [cascadeId]: { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: true, stepCount: 3 }
          }
        }
      }
      return {
        trajectorySummaries: {
          [cascadeId]: { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: false, stepCount: 7 }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const all = poll === 1
        ? [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_SWARM', metadata: { toolCall: { name: 'swarm' } } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '我已启动 Swarm 并行收尾。' } }
          ]
        : [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_SWARM', metadata: { toolCall: { name: 'swarm' } } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '我已启动 Swarm 并行收尾。' } },
            { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' },
            { status: 'CORTEX_STEP_STATUS_RUNNING', type: 'CORTEX_STEP_TYPE_RUN_COMMAND', metadata: { toolCall: { name: 'run_command' } } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '两位 Swarm 成员已全部完工。' } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '全书构建与排版检查 PASS。' } }
          ]
      return { steps: all.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '开swarm开始改了',
      write: true,
      signal: AbortSignal.timeout(10000),
      emit: (type, value) => {
        if (type === 'text') texts.push(value)
        if (type === 'log') logs.push(value)
      },
      rpc
    })
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(cwd, { recursive: true, force: true })
  }

  const combined = texts.join('')
  assert.match(combined, /我已启动 Swarm 并行收尾/)
  assert.match(combined, /两位 Swarm 成员已全部完工/)
  assert.match(combined, /全书构建与排版检查 PASS/)
  assert.ok(poll >= 2)
})

test('syncs late background task callback even after turn becomes idle', async () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oh-ag-late-')))
  const projectId = 'proj-2'
  const cascadeId = 'cas-2'
  let sentMsgId = ''
  let lateCallbackArrived = false
  const texts = []

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: projectId,
          projectResources: { resources: [{ folderUri: pathToFileURL(cwd).href }] }
        }]
      }
    }
    if (method === 'StartCascade') return { cascadeId }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            notFullyIdle: false,
            stepCount: lateCallbackArrived ? 4 : 2
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const all = lateCallbackArrived
        ? [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '正在后台构建，完成后立即同步结果。' } },
            { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '后台构建已完成，排版检查 PASS。' } }
          ]
        : [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '正在后台构建，完成后立即同步结果。' } }
          ]
      return { steps: all.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '开始改吧',
      write: true,
      signal: AbortSignal.timeout(10000),
      emit: (type, value) => { if (type === 'text') texts.push(value) },
      rpc
    })
    assert.match(texts.join(''), /正在后台构建/)
    lateCallbackArrived = true
    await new Promise(r => setTimeout(r, 2800))
    assert.match(texts.join(''), /后台构建已完成，排版检查 PASS/)
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(cwd, { recursive: true, force: true })
  }
})

test('emits waiting interaction step and resolves it via respondDesktopInteraction', async () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oh-ag-wait-')))
  const projectId = 'proj-3'
  const cascadeId = 'cas-3'
  const trajectoryId = 'traj-3'
  let sentMsgId = ''
  let approved = false
  let receivedInteractionReq = null
  const stepsEmitted = []
  const texts = []

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: projectId,
          projectResources: { resources: [{ folderUri: pathToFileURL(cwd).href }] }
        }]
      }
    }
    if (method === 'StartCascade') return { cascadeId }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'HandleCascadeUserInteraction') {
      receivedInteractionReq = body
      approved = true
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            trajectoryId,
            status: approved ? 'CASCADE_RUN_STATUS_IDLE' : 'CASCADE_RUN_STATUS_RUNNING',
            notFullyIdle: !approved,
            stepCount: approved ? 3 : 2
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const all = approved
        ? [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_VIEW_FILE', metadata: { toolCall: { name: 'read_file' } } },
            { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '已读取目标文件并完成分析。' } }
          ]
        : [
            { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
            {
              status: 'CORTEX_STEP_STATUS_WAITING',
              type: 'CORTEX_STEP_TYPE_VIEW_FILE',
              metadata: { toolCall: { name: 'read_file' } },
              requestedInteraction: {
                permission: {
                  resource: { action: 'read_file', target: '/Users/lin/code/other/load-admission.js' }
                }
              }
            }
          ]
      return { steps: all.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '读取外部文件',
      write: false,
      signal: AbortSignal.timeout(10000),
      emit: (type, value) => {
        if (type === 'text') texts.push(value)
        if (type === 'log' && String(value).startsWith('::step::')) {
          const parsed = JSON.parse(String(value).slice(8))
          stepsEmitted.push(parsed)
          if (parsed.status === 'waiting' && parsed.interaction) {
            const opt = parsed.interaction.options[0]
            void respondDesktopInteraction({
              cascadeId: parsed.interaction.cascadeId,
              trajectoryId: parsed.interaction.trajectoryId,
              stepIndex: parsed.interaction.stepIndex,
              payload: opt.payload
            })
          }
        }
      },
      rpc
    })
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(cwd, { recursive: true, force: true })
  }

  const waitingStep = stepsEmitted.find(s => s.status === 'waiting')
  assert.ok(waitingStep, 'should emit waiting step')
  assert.equal(waitingStep.interaction.target, '/Users/lin/code/other/load-admission.js')
  assert.equal(waitingStep.interaction.options.length, 4)
  assert.deepEqual(receivedInteractionReq, {
    cascadeId,
    interaction: {
      trajectoryId,
      stepIndex: 1,
      permission: { allow: true, scope: 'PERMISSION_SCOPE_ONCE' }
    }
  })
  const finalStep = stepsEmitted.find(s => s.id === waitingStep.id && s.status === 'done')
  assert.ok(finalStep, 'should emit terminal step after approval')
  assert.equal(finalStep.interaction, null)
  assert.match(texts.join(''), /已读取目标文件并完成分析/)
})

test('runDesktopTurn reuses existing active Antigravity project by name instead of throwing already_exists', async () => {
  const parent = mkdtempSync(path.join(tmpdir(), 'ominihive-ag-name-'))
  const cwd = path.join(parent, 'OminiHive')
  mkdirSync(cwd, { recursive: true })
  const existingProjectId = 'proj-existing-ominihive'
  const cascadeId = 'cascade-reuse-name-1'
  let sentMsgId = ''
  let startedProjectId = ''
  let createCalled = false

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [existingProjectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: existingProjectId,
          name: 'OminiHive',
          projectResources: { resources: [] }
        }]
      }
    }
    if (method === 'CreateProject') {
      createCalled = true
      throw Error('already_exists: project with name "OminiHive" already exists')
    }
    if (method === 'StartCascade') {
      startedProjectId = body?.projectEnvConfig?.projectId || ''
      return { cascadeId }
    }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            trajectoryId: 'traj-reuse-1',
            status: 'CASCADE_RUN_STATUS_IDLE',
            notFullyIdle: false,
            stepCount: 2
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const all = [
        { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
        { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '已在 OminiHive 项目下创建对话。' } }
      ]
      return { steps: all.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '继续讨论',
      write: false,
      signal: AbortSignal.timeout(10000),
      emit: () => {},
      rpc
    })
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(parent, { recursive: true, force: true })
  }

  assert.equal(createCalled, false, 'should not call CreateProject when active same-name project exists')
  assert.equal(startedProjectId, existingProjectId, 'should start cascade under existing OminiHive project')
})

test('runDesktopTurn avoids already_exists when an archived project holds the same name', async () => {
  const parent = mkdtempSync(path.join(tmpdir(), 'ominihive-ag-arch-'))
  const cwd = path.join(parent, 'OminiHive')
  mkdirSync(cwd, { recursive: true })
  const cascadeId = 'cascade-arch-1'
  let sentMsgId = ''
  let createdName = ''

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: ['proj-archived'] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: 'proj-archived',
          name: 'OminiHive',
          archived: true,
          projectResources: { resources: [] }
        }]
      }
    }
    if (method === 'CreateProject') {
      createdName = body?.project?.name || ''
      assert.notEqual(createdName, 'OminiHive', 'should pick a non-conflicting project name')
      return {}
    }
    if (method === 'StartCascade') return { cascadeId }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            trajectoryId: 'traj-arch-1',
            status: 'CASCADE_RUN_STATUS_IDLE',
            notFullyIdle: false,
            stepCount: 2
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const all = [
        { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
        { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '创建成功。' } }
      ]
      return { steps: all.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '新建测试',
      write: false,
      signal: AbortSignal.timeout(10000),
      emit: () => {},
      rpc
    })
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(parent, { recursive: true, force: true })
  }

  assert.ok(createdName.startsWith('OminiHive ('), `expected disambiguated name, got ${createdName}`)
})

test('runDesktopTurn dispatches /compact as a native SlashCommandScopeItem and succeeds without plannerResponse', async () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oh-ag-compact-')))
  const projectId = 'proj-compact'
  const cascadeId = 'cas-compact'
  let sentBody = null
  let compacted = false
  const texts = []
  const logs = []
  const contexts = []

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: projectId,
          projectResources: { resources: [{ folderUri: pathToFileURL(cwd).href }] }
        }]
      }
    }
    if (method === 'GetSlashCommands') {
      return {
        commands: [{
          info: { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'collapse_all' },
          title: 'compact',
          description: 'Compact the conversation now'
        }]
      }
    }
    if (method === 'SendUserCascadeMessage') {
      sentBody = body
      compacted = true
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            notFullyIdle: false,
            stepCount: compacted ? 6 : 4,
            trajectoryMetadata: { projectId }
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectoryGeneratorMetadata') {
      return {
        generatorMetadata: [{
          stepIndices: [2, 3],
          chatModel: {
            chatStartMetadata: { contextWindowMetadata: { maxContextTokens: 512000 } },
            usage: { inputTokens: '500000', outputTokens: '12000' }
          }
        }]
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const steps = [
        { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentBody?.clientMessageId || 'prev' } },
        {
          status: 'CORTEX_STEP_STATUS_DONE',
          type: 'CORTEX_STEP_TYPE_CHECKPOINT',
          metadata: {
            completedAt: '2026-11-30T07:10:46Z',
            modelUsage: { inputTokens: '512000', outputTokens: '6100', responseOutputTokens: '5400' },
            sourceTrajectoryStepInfo: { stepIndex: 5 }
          }
        }
      ]
      return { steps }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      session: cascadeId,
      prompt: '/compact',
      write: false,
      signal: AbortSignal.timeout(10000),
      emit: (type, value) => {
        if (type === 'text') texts.push(value)
        if (type === 'log') logs.push(value)
        if (type === 'context') contexts.push(value)
      },
      rpc
    })
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(cwd, { recursive: true, force: true })
  }

  assert.ok(sentBody, 'SendUserCascadeMessage should be called')
  assert.deepEqual(sentBody.items, [{
    item: {
      slashCommand: {
        info: { name: 'compact', type: 'SLASH_COMMAND_TYPE_SYSTEM', icon: 'collapse_all' }
      }
    }
  }])
  assert.match(texts.join(''), /已完成当前会话的上下文压缩/)
  assert.ok(logs.some(l => l.includes('已完成会话上下文压缩')))
  const lastCtx = contexts.at(-1)
  assert.equal(lastCtx?.usedTokens, 5400)
  assert.equal(lastCtx?.windowTokens, 512000)
  assert.equal(lastCtx?.compacted, true)
})


test('isDesktopCascadeActive stays true while child subagent trajectories are still running', () => {
  const summaries = {
    'parent-1': { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: false, stepCount: 10 },
    'sub-1': { status: 'CASCADE_RUN_STATUS_RUNNING', parentCascadeId: 'parent-1' },
    'sub-2': { status: 'CASCADE_RUN_STATUS_IDLE', parentCascadeId: 'parent-1' }
  }
  assert.equal(isDesktopCascadeActive(summaries, 'parent-1'), true)
  summaries['sub-1'].status = 'CASCADE_RUN_STATUS_IDLE'
  assert.equal(isDesktopCascadeActive(summaries, 'parent-1'), false)
  summaries['parent-1'].runningSubagentCount = 2
  assert.equal(isDesktopCascadeActive(summaries, 'parent-1'), true)
})

test('extractBackgroundTasksFromSteps and readDesktopBackgroundTasks return running Antigravity tasks', async () => {
  const steps = [
    { status: 'CORTEX_STEP_STATUS_DONE', userInput: { items: [] } },
    { status: 'CORTEX_STEP_STATUS_RUNNING', type: 'CORTEX_STEP_TYPE_RUN_COMMAND', metadata: { toolCall: { name: 'run_command', argumentsJson: JSON.stringify({ toolSummary: 'Run pure Qwen4 Actor on 21 games' }) } } },
    { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_RUN_COMMAND', runCommand: { commandLine: 'echo done' } },
    { status: 'CORTEX_STEP_STATUS_RUNNING', type: 'CORTEX_STEP_TYPE_RUN_COMMAND', runCommand: { commandLine: 'python download_model.py' } }
  ]
  const extracted = extractBackgroundTasksFromSteps(steps, 10)
  assert.equal(extracted.length, 2)
  assert.equal(extracted[0].id, 'ag-11')
  assert.equal(extracted[0].title, 'Run pure Qwen4 Actor on 21 games')
  assert.equal(extracted[1].id, 'ag-13')
  assert.equal(extracted[1].title, 'python download_model.py')

  const rpc = async (method) => {
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          'cas-bg': { status: 'CASCADE_RUN_STATUS_IDLE', stepCount: 4, lastModifiedTime: new Date().toISOString() }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') return { steps }
    return {}
  }
  const byCascade = await readDesktopBackgroundTasks(['cas-bg'], { rpc })
  assert.equal(byCascade['cas-bg']?.length, 2)
  assert.equal(byCascade['cas-bg'][0].title, 'Run pure Qwen4 Actor on 21 games')
})

test('runDesktopTurn clears recovered transient errorMessage and keeps watcher alive when background tasks or schedule timers are pending', async () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'oh-ag-retry-')))
  const projectId = 'proj-retry'
  const cascadeId = 'cas-retry'
  let sentMsgId = ''
  let resumedAfterSchedule = false
  const texts = []
  const logs = []
  const statuses = []

  const rpc = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return {
        projects: [{
          id: projectId,
          projectResources: { resources: [{ folderUri: pathToFileURL(cwd).href }] }
        }]
      }
    }
    if (method === 'StartCascade') return { cascadeId }
    if (method === 'SendUserCascadeMessage') {
      sentMsgId = body.clientMessageId
      return {}
    }
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            status: 'CASCADE_RUN_STATUS_IDLE',
            notFullyIdle: false,
            stepCount: resumedAfterSchedule ? 6 : 4
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const base = [
        { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
        { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', errorMessage: { error: { shortError: 'API error (attempt 1)' } } },
        { status: 'CORTEX_STEP_STATUS_RUNNING', type: 'CORTEX_STEP_TYPE_GENERIC', metadata: { toolCall: { name: 'schedule' } }, taskDetails: { id: 'cas-retry/task-2', title: '等待定时巡检触发' }, generic: { args: { DurationSeconds: 60 } } },
        { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '已提交分布式训练并挂起 60s 巡检。' } }
      ]
      const extra = resumedAfterSchedule ? [
        { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_SYSTEM_MESSAGE' },
        { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '巡检完成，训练指标已达标。' } }
      ] : []
      return { steps: [...base, ...extra].slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    await runDesktopTurn({
      cwd,
      prompt: '运行并巡检',
      write: true,
      signal: AbortSignal.timeout(10000),
      emit: (type, value) => {
        if (type === 'text') texts.push(value)
        if (type === 'log') logs.push(value)
        if (type === 'status') statuses.push(value)
      },
      rpc
    })
    assert.match(texts.join(''), /已提交分布式训练/)
    resumedAfterSchedule = true
    await new Promise(r => setTimeout(r, 2700))
    assert.match(texts.join(''), /巡检完成，训练指标已达标/)
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
    rmSync(cwd, { recursive: true, force: true })
  }

  // Case 2: trailing unrecovered error without pending background tasks still throws.
  const cascadeFail = 'cas-fail-tail'
  const rpcFail = async (method, body) => {
    if (method === 'ListProjects') return { projectIds: [projectId] }
    if (method === 'ReadProjects') {
      return { projects: [{ id: projectId, projectResources: { resources: [{ folderUri: pathToFileURL('/tmp').href }] } }] }
    }
    if (method === 'StartCascade') return { cascadeId: cascadeFail }
    if (method === 'SendUserCascadeMessage') { sentMsgId = body.clientMessageId; return {} }
    if (method === 'GetAllCascadeTrajectories') {
      return { trajectorySummaries: { [cascadeFail]: { status: 'CASCADE_RUN_STATUS_IDLE', notFullyIdle: false, stepCount: 2 } } }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      return {
        steps: [
          { status: 'CORTEX_STEP_STATUS_DONE', userInput: { clientMessageId: sentMsgId } },
          { status: 'CORTEX_STEP_STATUS_DONE', type: 'CORTEX_STEP_TYPE_ERROR_MESSAGE', errorMessage: { error: { shortError: 'fatal provider outage' } } }
        ].slice(body.stepOffset || 0)
      }
    }
    return {}
  }
  await assert.rejects(
    () => runDesktopTurn({ cwd: '/tmp', prompt: 'fail', write: false, signal: AbortSignal.timeout(5000), emit: () => {}, rpc: rpcFail }),
    /fatal provider outage/
  )
  stopWatchingDesktopCallbacks(cascadeFail)
})

test('parseAgPlanSteps parses update_steps markdown and args, and attachDesktopWatcher re-attaches live cascades without duplicating body text', async () => {
  const fromMd = parseAgPlanSteps({
    type: 'CORTEX_STEP_TYPE_GENERIC',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { toolCall: { name: 'update_steps' } },
    generic: {
      result: {
        stepRenderInfo: {
          title: '5 steps',
          markdown: '- [x] 完成步骤一\n- [>] 正在执行步骤二\n- [ ] 待做步骤三\n- [-] 跳过步骤四\n- [!] 失败步骤五\n'
        }
      }
    }
  })
  assert.deepEqual(fromMd, {
    title: '5 steps',
    steps: [
      { title: '完成步骤一', status: 'done' },
      { title: '正在执行步骤二', status: 'in_progress' },
      { title: '待做步骤三', status: 'pending' },
      { title: '跳过步骤四', status: 'skipped' },
      { title: '失败步骤五', status: 'failed' }
    ]
  })

  const fromArgs = parseAgPlanSteps({
    type: 'CORTEX_STEP_TYPE_GENERIC',
    metadata: { toolCall: { name: 'update_steps' } },
    generic: { args: { steps: [{ title: '构建镜像', status: 'in_progress' }, { title: '部署测试', status: 'pending' }] } }
  })
  assert.deepEqual(fromArgs?.steps, [
    { title: '构建镜像', status: 'in_progress' },
    { title: '部署测试', status: 'pending' }
  ])

  const cascadeId = 'cas-reattach'
  let finished = false
  const events = []
  const rpc = async (method, body) => {
    if (method === 'GetAllCascadeTrajectories') {
      return {
        trajectorySummaries: {
          [cascadeId]: {
            status: finished ? 'CASCADE_RUN_STATUS_IDLE' : 'CASCADE_RUN_STATUS_RUNNING',
            notFullyIdle: false,
            lastUserInputStepIndex: 0,
            lastModifiedTime: new Date().toISOString(),
            stepCount: finished ? 5 : 4
          }
        }
      }
    }
    if (method === 'GetCascadeTrajectorySteps') {
      const steps = [
        { status: 'CORTEX_STEP_STATUS_DONE', userInput: { items: [{ text: '开始部署' }] } },
        { status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '已开始传输镜像。' } },
        {
          status: 'CORTEX_STEP_STATUS_DONE',
          type: 'CORTEX_STEP_TYPE_GENERIC',
          metadata: { toolCall: { name: 'update_steps' } },
          generic: {
            result: {
              stepRenderInfo: {
                title: '构建并分发镜像',
                markdown: '- [x] 构建镜像\n- [>] 分发镜像至超算\n- [ ] 部署测试\n'
              }
            }
          }
        },
        {
          status: finished ? 'CORTEX_STEP_STATUS_DONE' : 'CORTEX_STEP_STATUS_RUNNING',
          type: 'CORTEX_STEP_TYPE_GENERIC',
          metadata: { toolCall: { name: 'run_command' } },
          taskDetails: { id: 'cas-reattach/task-3', title: '流式传输镜像至超算' }
        },
        ...(finished ? [{ status: 'CORTEX_STEP_STATUS_DONE', plannerResponse: { response: '全部镜像已就绪。' } }] : [])
      ]
      return { steps: steps.slice(body.stepOffset || 0) }
    }
    return {}
  }

  try {
    const activeInfo = await readDesktopActiveCascades([cascadeId], { rpc })
    assert.deepEqual(activeInfo.activeCascades, [cascadeId])
    assert.equal(activeInfo.tasksByCascade[cascadeId]?.[0]?.title, '流式传输镜像至超算')

    const attached = await attachDesktopWatcher({
      cascadeId,
      accessMode: 'workspace',
      onFollowup: (type, value) => events.push({ type, value }),
      rpc
    })
    assert.equal(attached, true)
    assert.ok(events.some(e => e.type === 'status' && e.value === '执行中'))
    assert.ok(events.some(e => e.type === 'log' && String(e.value).includes('"kind":"plan"') && String(e.value).includes('分发镜像至超算')))
    // Must not replay old terminal response text on re-attach.
    assert.equal(events.some(e => e.type === 'text' && String(e.value).includes('已开始传输镜像')), false)

    finished = true
    await new Promise(r => setTimeout(r, 2700))
    assert.ok(events.some(e => e.type === 'text' && String(e.value).includes('全部镜像已就绪')))
    assert.ok(events.some(e => e.type === 'status' && e.value === '完成'))
  } finally {
    stopWatchingDesktopCallbacks(cascadeId)
  }
})

test('antigravityAccountKey keeps the legacy key for the first account and splits the others', () => {
  assert.equal(antigravityAccountKey('a@gmail.com', 'a@gmail.com'), 'Antigravity')
  assert.equal(antigravityAccountKey('b@gmail.com', 'a@gmail.com'), 'Antigravity:acct:b@gmail.com')
  assert.equal(antigravityAccountKey('', 'a@gmail.com'), 'Antigravity')
  assert.equal(antigravityAccountKey('b@gmail.com', ''), 'Antigravity')
})
