import test from 'node:test'
import assert from 'node:assert/strict'
import {
  claudeContextTokens, claudeWindowFromResult, readCodexTokenUsage, codexUsageFromRollout,
  claudeUsageFromTranscript, antigravityContextFromGenerators, claudeProjectDirName, createContextUsage,
  kimiUsageFromWire, kimiWindowFromConfig
} from '../desktop/context-usage.mjs'
import { mapCodexRateLimits, parseAgyUsage, agyRanModelTurn, versionAtLeast, mapVolcQuota, mapBagaQuota, createAgentQuota, readAgyQuota, runInProcessGroup } from '../desktop/agent-quota.mjs'
import { mapMemberApiPath, parseBagaWorkspace, resolveBagaConfig, getBagaConfigStatus, saveBagaConfig, clearBagaConfig, createBagaQuotaClient } from '../desktop/baga-quota.mjs'

test('claude context tokens sum input, cache and output', () => {
  assert.equal(claudeContextTokens({ input_tokens: 2, cache_creation_input_tokens: 1176, cache_read_input_tokens: 121537, output_tokens: 617 }), 123332)
  assert.equal(claudeContextTokens(null), 0)
})

test('claude window prefers the main model over subagent models', () => {
  const modelUsage = {
    'claude-haiku-5-5': { contextWindow: 200000 },
    'claude-opus-5-5[1m]': { contextWindow: 1000000 },
  }
  assert.equal(claudeWindowFromResult(modelUsage, 'claude-opus-5-5[1m]'), 1000000)
  assert.equal(claudeWindowFromResult(modelUsage, 'claude-haiku-5-5'), 200000)
  assert.equal(claudeWindowFromResult({}, 'x'), 0)
})

test('codex token usage reads last turn and model window', () => {
  assert.deepEqual(readCodexTokenUsage({ tokenUsage: { last: { totalTokens: 44171 }, total: { totalTokens: 999999 }, modelContextWindow: 828400 } }), { usedTokens: 44171, windowTokens: 828400 })
  assert.equal(readCodexTokenUsage({ tokenUsage: { last: { totalTokens: 0 } } }), null)
})

test('codex rollout tail yields the newest token_count', () => {
  const lines = [
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 100 }, model_context_window: 1000 } } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'message' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: { last_token_usage: { total_tokens: 250 }, model_context_window: 1000 } } }),
    'partial-line-{'
  ].join('\n')
  assert.deepEqual(codexUsageFromRollout(lines), { usedTokens: 250, windowTokens: 1000 })
})

test('claude transcript skips sidechain messages', () => {
  const lines = [
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 } } }),
    JSON.stringify({ type: 'assistant', isSidechain: true, message: { model: 'claude-haiku-5-5', usage: { input_tokens: 99999 } } })
  ].join('\n')
  assert.deepEqual(claudeUsageFromTranscript(lines), { usedTokens: 15, responseModel: 'claude-opus-5-5' })
})

test('antigravity context uses reported usage, not the inflated estimate', () => {
  const meta = est => ({ contextWindowMetadata: { estimatedTokensUsed: est, maxContextTokens: 512000 } })
  const list = [
    { chatModel: { chatStartMetadata: meta(638887), usage: { inputTokens: '4086', cacheReadTokens: '488102', outputTokens: '1728' } } },
    { chatModel: { chatStartMetadata: meta(641886), usage: { inputTokens: '495197', outputTokens: '836' } } },
    // still streaming: no usage yet
    { chatModel: { chatStartMetadata: meta(650000) } }
  ]
  assert.deepEqual(antigravityContextFromGenerators(list), { usedTokens: 496033, windowTokens: 512000 })
  // Without any usage the estimate is the fallback.
  assert.deepEqual(antigravityContextFromGenerators([{ chatModel: { chatStartMetadata: meta(124448) } }]), { usedTokens: 124448, windowTokens: 512000 })
})

test('claude project dir name replaces every non-alphanumeric char', () => {
  assert.equal(claudeProjectDirName('/Users/lin/code/OminiHive'), '-Users-lin-code-OminiHive')
  assert.equal(claudeProjectDirName('/tmp/a_b.c'), '-tmp-a-b-c')
})

test('context store resets readings when the native session changes and learns windows', () => {
  const store = createContextUsage({})
  store.update('r', 'Claude', { sessionId: 's1', model: 'claude-opus-5-5' })
  store.update('r', 'Claude', { usedTokens: 50000 })
  assert.equal(store.snapshot('r').Claude.windowTokens, null)
  store.update('r', 'Claude', { windowTokens: 200000 })
  assert.equal(store.snapshot('r').Claude.percentage, 25)
  store.update('r', 'Claude', { sessionId: 's2', model: 'claude-opus-5-5' })
  assert.equal(store.snapshot('r').Claude.usedTokens, null)
  // The learned window for the model still applies to the new session.
  store.update('r', 'Claude', { usedTokens: 100000 })
  assert.equal(store.snapshot('r').Claude.percentage, 50)
  store.update('r', 'Gemini', { usedTokens: 1 })
  assert.equal(store.snapshot('r').Gemini, undefined)
})

test('context store tracks live agents', () => {
  const store = createContextUsage({})
  store.update('r', 'Codex', { usedTokens: 10, windowTokens: 100 })
  store.setLive('r', 'Codex', true)
  assert.equal(store.snapshot('r').Codex.live, true)
  assert.ok(store.liveSignature())
  store.setLive('r', 'Codex', false)
  assert.equal(store.liveSignature(), '')
})

test('codex rate limits map to labelled windows', () => {
  const q = mapCodexRateLimits({
    rateLimits: { primary: { usedPercent: 71, windowDurationMins: 10080, resetsAt: 1795587093 }, secondary: null, planType: 'prolite' },
    rateLimitResetCredits: { availableCount: 2 }
  }, { email: 'a@b.c' })
  assert.equal(q.plan, 'prolite')
  assert.equal(q.resetCredits, 2)
  assert.deepEqual(q.groups[0].buckets, [{ id: 'w10080', label: '每周', minutes: 10080, usedPercent: 71, resetsAt: 1795587093000 }])
  const both = mapCodexRateLimits({ rateLimits: { primary: { usedPercent: 10, windowDurationMins: 300 }, secondary: { usedPercent: 40, windowDurationMins: 10080 } } })
  assert.deepEqual(both.groups[0].buckets.map(b => b.label), ['5h', '每周'])
  assert.equal(mapCodexRateLimits({}), null)
})

test('agy usage envelope parses groups and drops disabled buckets', () => {
  const stdout = 'log noise\n' + JSON.stringify({
    conversation_id: '', status: 'SUCCESS', num_turns: 0,
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [
        { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.98, reset_time: '2026-11-28T11:14:10Z' },
        { id: 'gemini-5h', window: '5h', remaining_fraction: 0.93, reset_time: '2026-11-21T16:14:10Z' }
      ] },
      { name: 'Claude and GPT models', buckets: [{ id: '3p-5h', window: '5h', remaining_fraction: 1, disabled: true }] }
    ] } }
  })
  const q = parseAgyUsage(stdout)
  assert.equal(q.groups.length, 1)
  assert.equal(q.groups[0].name, 'Gemini')
  assert.deepEqual(q.groups[0].buckets.map(b => [b.label, b.usedPercent]), [['每周', 2], ['5h', 7]])
  assert.equal(agyRanModelTurn(stdout), false)
  assert.equal(parseAgyUsage(JSON.stringify({ status: 'SUCCESS', response: 'hello', num_turns: 1, conversation_id: 'x' })), null)
  assert.equal(agyRanModelTurn(JSON.stringify({ status: 'SUCCESS', num_turns: 1 })), true)
})

test('agy version gate', () => {
  assert.equal(versionAtLeast('1.5.14', '1.1.11'), true)
  assert.equal(versionAtLeast('agy 1.1.11', '1.1.11'), true)
  assert.equal(versionAtLeast('1.1.9', '1.1.11'), false)
  assert.equal(versionAtLeast('', '1.1.11'), false)
})

test('claude /context report parses used and window tokens', async () => {
  const { parseClaudeContextReport } = await import('../desktop/claude-window.mjs')
  assert.deepEqual(parseClaudeContextReport('## Context Usage\n\n**Model:** claude-opus-5-5  \n**Tokens:** 9.7k / 1m (1%)'), { usedTokens: 9700, windowTokens: 1000000 })
  assert.deepEqual(parseClaudeContextReport('**Tokens:** 150.2k / 200k (75%)'), { usedTokens: 150200, windowTokens: 200000 })
  assert.equal(parseClaudeContextReport('no report'), null)
})

test('context store probes a Claude window once and applies it', async () => {
  let calls = 0, changed = 0
  const store = createContextUsage({ probeWindow: async () => { calls++; return 1000000 }, onChange: () => changed++ })
  store.update('r', 'Claude', { sessionId: 's', model: 'claude-opus-5-5', usedTokens: 250000 })
  assert.equal(store.snapshot('r').Claude.percentage, null)
  store.snapshot('r')
  await new Promise(r => setTimeout(r, 10))
  assert.equal(calls, 1)
  assert.equal(changed, 1)
  assert.equal(store.snapshot('r').Claude.percentage, 25)
})

test('claude transcript image scan counts sent payloads and resets after compaction', async () => {
  const { scanClaudeImages, scanTranscriptLine } = await import('../desktop/context-usage.mjs')
  const { mkdtempSync, writeFileSync, appendFileSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default
  const img = 'A'.repeat(1000)
  const imageLine = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: [{ type: 'image', source: { type: 'base64', data: img, media_type: 'image/png' } }] }] }, toolUseResult: { type: 'image', file: { base64: img, type: 'image/png' } } })
  assert.deepEqual(scanTranscriptLine(imageLine), { count: 1, bytes: 2000, sentBytes: 1000, compact: false })
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'omh-img-')), 's.jsonl')
  writeFileSync(file, imageLine + '\n' + JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }) + '\n')
  const a = await scanClaudeImages(file)
  assert.equal(a.count, 1); assert.equal(a.bytes, 2000); assert.equal(a.ctxCount, 1); assert.equal(a.ctxBytes, 1000)
  appendFileSync(file, JSON.stringify({ type: 'system', subtype: 'compact_boundary' }) + '\n' + imageLine + '\n' + '{"partial":')
  const b = await scanClaudeImages(file, a)
  assert.equal(b.count, 2); assert.equal(b.ctxCount, 1)
  // The unfinished last line is left for the next scan.
  appendFileSync(file, '1}\n')
  const c = await scanClaudeImages(file, b)
  assert.equal(c.count, 2); assert.ok(c.offset > b.offset)
})

test('hydrated transcript model is kept as response model, not the displayed model', () => {
  const store = createContextUsage({})
  store.update('r', 'Claude', { sessionId: 's', responseModel: 'deepseek-v4-1-flash-economy', usedTokens: 100 })
  assert.equal(store.snapshot('r').Claude.model, '')
  store.update('r', 'Claude', { model: 'claude-opus-5-5' })
  assert.equal(store.snapshot('r').Claude.model, 'claude-opus-5-5')
})

test('hydration picks the most recently written session among route bindings', async () => {
  const { mkdtempSync, writeFileSync, utimesSync, mkdirSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default
  // Claude transcripts are found under ~/.claude/projects; point HOME at a sandbox.
  const home = mkdtempSync(path.join(tmpdir(), 'omh-home-'))
  const projects = path.join(home, '.claude', 'projects', '-p')
  mkdirSync(projects, { recursive: true })
  const line = (model, tokens) => JSON.stringify({ type: 'assistant', timestamp: '2026-11-19T15:46:33Z', message: { model, usage: { input_tokens: tokens } } }) + '\n'
  writeFileSync(path.join(projects, 'old.jsonl'), line('deepseek-v4-1-flash-economy', 111))
  writeFileSync(path.join(projects, 'new.jsonl'), line('claude-opus-5-5', 222))
  utimesSync(path.join(projects, 'old.jsonl'), new Date(Date.now() - 86400000), new Date(Date.now() - 86400000))
  const prevHome = process.env.HOME
  const prevUserProfile = process.env.USERPROFILE
  process.env.HOME = home
  process.env.USERPROFILE = home
  try {
    const store = createContextUsage({})
    await store.hydrate('r', [{ agent: 'Claude', native: 'old' }, { agent: 'Claude:route:gw.example', native: 'new' }])
    const snap = store.snapshot('r').Claude
    assert.equal(snap.usedTokens, 222)
    assert.equal(snap.measuredAt, Date.parse('2026-11-19T15:46:33Z'))
  } finally {
    if (prevHome === undefined) delete process.env.HOME
    else process.env.HOME = prevHome
    if (prevUserProfile === undefined) delete process.env.USERPROFILE
    else process.env.USERPROFILE = prevUserProfile
  }
})

test('antigravity desktop tool policy follows access mode', async () => {
  const { desktopToolConfig, autoApprovalPayload } = await import('../desktop/antigravity-desktop.mjs')
  const full = desktopToolConfig('full', '/p')
  assert.equal(full.autoInteractionBehavior, 1)
  assert.equal(full.permissionConfig.effectivePermissionPreset, 3)
  assert.ok(full.permissionConfig.effectiveGrants.allow.includes('read_file(*)'))
  assert.deepEqual(desktopToolConfig('workspace', '/p'), {})
  const ro = desktopToolConfig('read-only', '/p')
  assert.equal(ro.autoInteractionBehavior, 2)
  assert.deepEqual(ro.permissionConfig.effectiveGrants.allow, ['read_file(/p)'])

  const conv = { permission: { allow: true, scope: 'PERMISSION_SCOPE_CONVERSATION' } }
  assert.deepEqual(autoApprovalPayload({ kind: 'filePermission', options: [{ id: 'once', payload: { a: 1 } }, { id: 'conversation', payload: conv }] }), conv)
  assert.deepEqual(autoApprovalPayload({ kind: 'runCommand', options: [{ id: 'allow', payload: { runCommand: { confirm: true } } }] }), { runCommand: { confirm: true } })
  // Questions need the user's answer; full access must not invent one.
  assert.equal(autoApprovalPayload({ kind: 'question', options: [{ id: 'once', payload: {} }] }), null)
})

test('volcengine coding plan maps into unified ProviderQuota windows and states', async () => {
  const ready = mapVolcQuota({
    state: 'ready',
    checkedAt: 1796002100000,
    windows: [
      { id: 'monthly', used: 0.19, reset: 1797868740000 },
      { id: 'session', used: 0.02, reset: 1796019840000 },
      { id: 'weekly', used: 0, reset: 1796572800000 }
    ]
  })
  assert.equal(ready.provider, 'Volcengine')
  assert.equal(ready.state, 'ready')
  assert.equal(ready.plan, 'Coding Plan')
  assert.deepEqual(ready.groups[0].buckets.map(b => [b.label, b.usedPercent]), [
    ['5h', 0.02],
    ['每周', 0],
    ['每月', 0.19]
  ])

  const login = mapVolcQuota({ state: 'login', message: '请登录火山账号' })
  assert.equal(login.state, 'login')
  assert.equal(login.message, '请登录火山账号')

  const empty = mapVolcQuota({ state: 'empty', message: '无生效套餐' })
  assert.equal(empty.state, 'unavailable')

  // Coding Plan usage needs Ark SSO STS; a plain API-key login must surface as a login state,
  // not as an authoritative empty/error quota.
  const { readPlan } = await import('../desktop/volc-quota.mjs')
  const sso = readPlan({
    items: [{
      product: 'coding-plan',
      subscribed: false,
      error: 'GetCodingPlanUsage requires Volcengine Ark SSO STS, please run `arkcli auth login volc-sso`: CredentialInvalid (HTTP 401)'
    }]
  })
  assert.equal(sso.state, 'login')
  assert.match(sso.message, /登录/)
})

test('volcano auth status separates never-connected, other-plan and expired-plan accounts', async () => {
  const { parseVolcAuthStatus } = await import('../desktop/volc-quota.mjs')

  // Fresh machine: arkcli created a config directory but has no account or profiles.
  const fresh = parseVolcAuthStatus({
    auth_method: 'none',
    logged_in: false,
    hint: 'run `arkcli auth login` or `arkcli auth login volc-sso`'
  })
  assert.equal(fresh.loggedIn, false)
  assert.equal(fresh.hasAccount, false)
  assert.equal(fresh.hasCodingPlan, false)

  // Explicit logout keeps the plan profile, so a real plan holder still gets a re-login card.
  const loggedOut = parseVolcAuthStatus({
    auth_method: 'none',
    logged_in: false,
    active_profile: { type: 'coding-plan' },
    profiles_summary: [{ name: 'coding-plan_cn-beijing_personal', type: 'coding-plan' }]
  })
  assert.equal(loggedOut.hasProfiles, true)
  assert.equal(loggedOut.hasCodingPlan, true)

  // A Volcano account with only a platform/API-key profile has no Coding Plan quota to show.
  const apiOnly = parseVolcAuthStatus({
    logged_in: true,
    active_profile: { type: 'platform' },
    profiles_summary: [{ name: 'platform_cn-beijing_accountwide', type: 'platform' }]
  })
  assert.equal(apiOnly.hasAccount, true)
  assert.equal(apiOnly.hasCodingPlan, false)

  assert.equal(parseVolcAuthStatus(null), null)
})

test('volcengine quota hides a login prompt when the machine has no Coding Plan account', async () => {
  let auth = { loggedIn: false, hasAccount: false, hasProfiles: false, hasCodingPlan: false }
  let reads = 0
  const volcClient = {
    status: async () => auth,
    read: async () => {
      reads++
      return { state: 'login', message: '火山登录已失效或未完成，请重新登录购买 Coding Plan 的火山账号。' }
    }
  }
  const quota = createAgentQuota({ binary: () => '', env: async () => ({}), volcClient })

  const hidden = await quota.readOne('Volcengine', true)
  assert.equal(hidden.state, 'unavailable')
  assert.match(hidden.message, /未连接/)

  // A logged-out Coding Plan holder keeps the login state so the in-app re-login button works.
  auth = { loggedIn: false, hasAccount: true, hasProfiles: true, hasCodingPlan: true }
  const expired = await quota.readOne('Volcengine', true)
  assert.equal(expired.state, 'login')
  assert.equal(reads, 2)

  // A ready reading never asks auth status, so normal refreshes keep their current cost.
  let statusCalls = 0
  const readyQuota = createAgentQuota({
    binary: () => '',
    env: async () => ({}),
    volcClient: {
      status: async () => { statusCalls++; return auth },
      read: async () => ({
        state: 'ready',
        checkedAt: Date.now(),
        windows: [{ id: 'session', used: 5, reset: Date.now() + 3600000 }]
      })
    }
  })
  const ready = await readyQuota.readOne('Volcengine', true)
  assert.equal(ready.state, 'ready')
  assert.equal(statusCalls, 0)
})

test('antigravityContextFromGenerators resets usage after a completed checkpoint step', () => {
  const gens = [{
    stepIndices: [574, 575],
    chatModel: {
      chatStartMetadata: { contextWindowMetadata: { maxContextTokens: 512000, estimatedTokensUsed: 644562 } },
      usage: { inputTokens: '8201', cacheReadTokens: '499675', outputTokens: '10469' }
    }
  }]
  const checkpoint = {
    type: 'CORTEX_STEP_TYPE_CHECKPOINT',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: {
      completedAt: '2026-11-30T07:10:46.257053Z',
      modelUsage: { inputTokens: '522679', outputTokens: '6818', responseOutputTokens: '5794' },
      sourceTrajectoryStepInfo: { stepIndex: 578 }
    }
  }
  const compacted = antigravityContextFromGenerators(gens, [checkpoint], { tailOffset: 576 })
  assert.equal(compacted.usedTokens, 5794)
  assert.equal(compacted.windowTokens, 512000)
  assert.equal(compacted.compacted, true)
  assert.equal(compacted.measuredAt, Date.parse('2026-11-30T07:10:46.257053Z'))

  // Once a newer generator runs after step 578, its live usage supersedes the checkpoint.
  const gensAfter = [...gens, {
    stepIndices: [580, 581],
    chatModel: {
      chatStartMetadata: { contextWindowMetadata: { maxContextTokens: 512000 } },
      usage: { inputTokens: '19000', cacheReadTokens: '2000', outputTokens: '500' }
    }
  }]
  const resumed = antigravityContextFromGenerators(gensAfter, [checkpoint], { tailOffset: 578 })
  assert.equal(resumed.usedTokens, 21500)
  assert.equal(resumed.compacted, undefined)
})

test('context store clears stale usedTokens when compacted without a numeric reading and respects Claude compact_boundary', () => {
  const store = createContextUsage({})
  store.update('r', 'Claude', { sessionId: 's1', usedTokens: 180000, windowTokens: 200000 })
  assert.equal(store.snapshot('r').Claude.percentage, 90)
  store.update('r', 'Claude', { compacted: true })
  assert.equal(store.snapshot('r').Claude.usedTokens, null)
  assert.equal(store.snapshot('r').Claude.percentage, null)

  const transcript = [
    JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', usage: { input_tokens: 180000, output_tokens: 500 } } }),
    JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-11-30T07:10:00Z' })
  ].join('\n')
  const parsed = claudeUsageFromTranscript(transcript)
  assert.equal(parsed.usedTokens, null)
  assert.equal(parsed.compacted, true)
})

test('kimi wire usage follows the latest reading and resets after compaction', () => {
  const line = o => JSON.stringify(o)
  const before = [
    line({ type: 'profile.bind', agentId: 'main', modelAlias: 'huoshan/kimi-k3.1-pro' }),
    line({ type: 'usage.record', agentId: 'main', model: 'huoshan/kimi-k3.1-pro', usage: { inputOther: 9228, output: 178, inputCacheRead: 4096, inputCacheCreation: 0 }, usageScope: 'turn', time: 1000 }),
    line({ type: 'token_counting.measured', agentId: 'main', tokens: 13548, time: 2000 }),
    line({ type: 'usage.record', agentId: 'sub-1', usage: { inputOther: 999999 }, usageScope: 'turn', time: 2500 })
  ]
  assert.deepEqual(kimiUsageFromWire(before.join('\n')), { usedTokens: 13548, model: 'huoshan/kimi-k3.1-pro', measuredAt: 2000 })

  const compacted = [...before,
    line({ type: 'usage.record', model: 'huoshan/kimi-k3.1-pro', usage: { inputOther: 77088, output: 1986 }, usageScope: 'session', time: 3000 }),
    line({ type: 'context.apply_compaction', summary: '...' }),
    line({ type: 'full_compaction.complete', time: 3100 })
  ]
  assert.deepEqual(kimiUsageFromWire(compacted.join('\n')), { compacted: true, model: 'huoshan/kimi-k3.1-pro', measuredAt: 3100 })

  const resumed = [...compacted, line({ type: 'usage.record', usage: { inputOther: 21837, output: 1972 }, usageScope: 'turn', time: 4000 })]
  assert.equal(kimiUsageFromWire(resumed.join('\n')).usedTokens, 23809)
  assert.equal(kimiUsageFromWire(''), null)
})

test('kimi window comes from max_context_size of the model in config.toml', () => {
  const toml = [
    'default_model = "huoshan/kimi-k3.1-pro"',
    '[models."huoshan/kimi-k3.1-pro"]',
    'model = "kimi-k3.1-pro"',
    'max_context_size = 262144',
    '[models.other]',
    'max_context_size = 128000'
  ].join('\n')
  assert.equal(kimiWindowFromConfig(toml, 'huoshan/kimi-k3.1-pro'), 262144)
  assert.equal(kimiWindowFromConfig(toml, 'other'), 128000)
  assert.equal(kimiWindowFromConfig(toml, 'missing'), 0)
})

test('baga member api path rewrites workspace endpoints and parses cockpit 5h/7d windows', async () => {
  assert.equal(mapMemberApiPath('/api/admin/workspace', 'member'), '/api/workspace')
  assert.equal(mapMemberApiPath('/api/admin/usage?range=7d', 'member'), '/api/workspace/usage?range=7d')
  assert.equal(mapMemberApiPath('/api/admin/workspace', 'admin'), '/api/admin/workspace')

  const parsed = parseBagaWorkspace({
    cockpits: [{
      id: 'rx_1',
      name: '天天向上',
      instances: [{
        id: 'rx_1',
        display_name: '20套餐',
        online: true,
        enabled: 1,
        quota: {
          snapshot_at: 1796175000,
          windows: {
            five_hour: { expired: false, used_ratio: 0.23, resets_at: 1796180400 },
            seven_day: { expired: false, used_ratio: 0.30, resets_at: 1796457600 }
          }
        }
      }]
    }]
  }, 1796175050000)

  assert.equal(parsed.provider, 'Claude')
  assert.equal(parsed.state, 'ready')
  assert.equal(parsed.cockpit, '天天向上')
  assert.equal(parsed.account, '20套餐')
  assert.equal(parsed.online, true)
  assert.deepEqual(parsed.groups[0].buckets, [
    { id: 'five_hour', label: '5h', minutes: 300, usedPercent: 23, resetsAt: 1796180400000, precise: true },
    { id: 'seven_day', label: '7d', minutes: 10080, usedPercent: 30, resetsAt: 1796457600000, precise: true }
  ])

  // Passed reset window marks resetPassed=true and zeroes usedPercent
  const afterReset = parseBagaWorkspace({
    cockpits: [{
      name: '天天向上',
      instances: [{
        id: 'rx_1',
        display_name: '20套餐',
        online: true,
        enabled: 1,
        quota: {
          snapshot_at: 1796180600,
          windows: {
            five_hour: { expired: false, used_ratio: 0.25, resets_at: 1796180400 },
            seven_day: { expired: false, used_ratio: 0.33, resets_at: 1796457600 }
          }
        }
      }]
    }]
  }, 1796180600000)
  assert.equal(afterReset.groups[0].buckets[0].usedPercent, 0)
  assert.equal(afterReset.groups[0].buckets[0].resetPassed, true)

  const { effectiveBucket } = await import('../src/usageFormat.ts')
  const normalized = effectiveBucket({ id: 'w', label: '5h', minutes: 300, usedPercent: 54, resetsAt: 1000 }, 2000)
  assert.equal(normalized.usedPercent, 0)
  assert.equal(normalized.resetsAt, null)
  assert.equal(normalized.resetPassed, true)
})

test('baga client reuses session cookie, re-logins on 401, and syncs config cache', async () => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default

  const dir = mkdtempSync(path.join(tmpdir(), 'omh-baga-'))
  try {
    const srcCfg = path.join(dir, 'baga.config.json')
    const cacheCfg = path.join(dir, 'userData', 'baga-config.json')
    writeFileSync(srcCfg, JSON.stringify({ baseUrl: 'https://baga.example', username: 'u', password: 'p' }))

    const resolved = resolveBagaConfig({ configPaths: [srcCfg], cacheFile: cacheCfg, env: {} })
    assert.equal(resolved.username, 'u')
    assert.ok(existsSync(cacheCfg))

    let loginCount = 0
    let workspaceRejectOnce = false
    const calls = []
    const client = createBagaQuotaClient({
      resolveConfig: () => resolved,
      fetchImpl: async (url, opts) => {
        calls.push({ url, cookie: opts?.headers?.Cookie || '' })
        if (url.endsWith('/api/login')) {
          loginCount++
          return {
            ok: true,
            status: 200,
            headers: { getSetCookie: () => [`sid=tok${loginCount}; Path=/; HttpOnly`] },
            text: async () => '{}'
          }
        }
        if (url.endsWith('/api/session')) {
          return {
            ok: true,
            status: 200,
            headers: { getSetCookie: () => [] },
            text: async () => JSON.stringify({ authenticated: true, user: { role: 'member', csrf: 'c1' } })
          }
        }
        if (url.endsWith('/api/workspace')) {
          if (workspaceRejectOnce) {
            workspaceRejectOnce = false
            return {
              ok: false,
              status: 401,
              headers: { getSetCookie: () => [] },
              text: async () => JSON.stringify({ error: { message: 'expired' } })
            }
          }
          return {
            ok: true,
            status: 200,
            headers: { getSetCookie: () => [] },
            text: async () => JSON.stringify({
              cockpits: [{
                name: '天天向上',
                instances: [{
                  id: 'acc1',
                  display_name: '20套餐',
                  online: true,
                  enabled: 1,
                  quota: {
                    snapshot_at: 1000,
                    windows: {
                      five_hour: { used_ratio: 0.23, resets_at: 2000 },
                      seven_day: { used_ratio: 0.30, resets_at: 9000 }
                    }
                  }
                }]
              }]
            })
          }
        }
        throw Error('unexpected url: ' + url)
      }
    })

    const first = await client.read()
    assert.equal(first.state, 'ready')
    assert.equal(loginCount, 1)

    // Second read reuses cookie without logging in again
    const second = await client.read()
    assert.equal(second.state, 'ready')
    assert.equal(loginCount, 1)

    // Expired session triggers automatic re-login
    workspaceRejectOnce = true
    const third = await client.read()
    assert.equal(third.state, 'ready')
    assert.equal(loginCount, 2)

    const quotaStore = createAgentQuota({
      binary: () => '',
      env: async () => ({}),
      bagaClient: client
    })
    const claudeQuota = await quotaStore.readOne('Claude', true)
    assert.equal(claudeQuota.provider, 'Claude')
    assert.equal(claudeQuota.cockpit, '天天向上')
    assert.equal(mapBagaQuota({ state: 'unavailable', message: '未配置' }).state, 'unavailable')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('claude transcript scan counts compact_boundary system lines without false positives', async () => {
  const { scanClaudeImages, scanTranscriptLine } = await import('../desktop/context-usage.mjs')
  const { mkdtempSync, writeFileSync, appendFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default

  // Mentioning "compact_boundary" in normal assistant prose must not count as a compaction.
  assert.equal(scanTranscriptLine(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'saw compact_boundary in logs' }] } })).compact, false)
  assert.equal(scanTranscriptLine(JSON.stringify({ type: 'system', subtype: 'compact_boundary' })).compact, true)

  const dir = mkdtempSync(path.join(tmpdir(), 'omh-claude-cmp-'))
  try {
    const file = path.join(dir, 'session.jsonl')
    writeFileSync(file, [
      JSON.stringify({ type: 'user', message: { content: 'mention compact_boundary' } }),
      JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-01T00:00:00Z' })
    ].join('\n') + '\n')
    const first = await scanClaudeImages(file)
    assert.equal(first.compactions, 1)

    appendFileSync(file, JSON.stringify({ type: 'system', subtype: 'compact_boundary', timestamp: '2026-12-01T01:00:00Z' }) + '\n')
    const second = await scanClaudeImages(file, first)
    assert.equal(second.compactions, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('codex rollout compaction scan deduplicates paired compacted + context_compacted entries', async () => {
  const { scanCodexCompactions, scanCodexCompactionLine } = await import('../desktop/context-usage.mjs')
  const { mkdtempSync, writeFileSync, appendFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default

  assert.equal(scanCodexCompactionLine(JSON.stringify({ type: 'compacted', payload: { message: '' } })), 'record')
  assert.equal(scanCodexCompactionLine(JSON.stringify({ type: 'event_msg', payload: { type: 'context_compacted' } })), 'event')
  assert.equal(scanCodexCompactionLine(JSON.stringify({ type: 'response_item', payload: { content: 'context_compacted' } })), null)

  const dir = mkdtempSync(path.join(tmpdir(), 'omh-codex-cmp-'))
  try {
    // Older rollout format emits both a compacted record and a context_compacted event per compaction.
    const paired = path.join(dir, 'paired.jsonl')
    writeFileSync(paired, [
      JSON.stringify({ type: 'compacted', payload: { message: '' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'context_compacted' } })
    ].join('\n') + '\n')
    const a = await scanCodexCompactions(paired)
    assert.equal(a.count, 1)

    appendFileSync(paired, JSON.stringify({ type: 'compacted', payload: { message: '' } }) + '\n')
    const b = await scanCodexCompactions(paired, a)
    assert.equal(b.count, 2)

    // Event-only fallback still counts accurately.
    const eventOnly = path.join(dir, 'event-only.jsonl')
    writeFileSync(eventOnly, [
      JSON.stringify({ type: 'event_msg', payload: { type: 'context_compacted' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'context_compacted' } })
    ].join('\n') + '\n')
    const c = await scanCodexCompactions(eventOnly)
    assert.equal(c.count, 2)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('antigravity checkpoint counter only counts completed checkpoints', async () => {
  const { countAntigravityCheckpoints } = await import('../desktop/antigravity-desktop.mjs')
  const steps = [
    { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_RUNNING' },
    { type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE', status: 'CORTEX_STEP_STATUS_DONE' },
    { type: 'CORTEX_STEP_TYPE_CHECKPOINT', status: 'CORTEX_STEP_STATUS_DONE' }
  ]
  assert.equal(countAntigravityCheckpoints(steps), 2)
  assert.equal(countAntigravityCheckpoints([]), 0)
})

test('context store exposes compactionCount, increments on live compaction, and resets on session switch', () => {
  const store = createContextUsage({})
  store.update('r', 'Codex', { sessionId: 's1', usedTokens: 100000, windowTokens: 200000 })
  assert.equal(store.snapshot('r').Codex.compactionCount, 0)
  store.update('r', 'Codex', { compacted: true })
  assert.equal(store.snapshot('r').Codex.compactionCount, 1)
  store.update('r', 'Codex', { compacted: true })
  assert.equal(store.snapshot('r').Codex.compactionCount, 2)
  // Explicit authoritative count overrides incremental estimate.
  store.update('r', 'Antigravity', { sessionId: 'c1', usedTokens: 50000, windowTokens: 512000, compactionCount: 3 })
  assert.equal(store.snapshot('r').Antigravity.compactionCount, 3)
  // Switching session resets compactionCount.
  store.update('r', 'Codex', { sessionId: 's2' })
  assert.equal(store.snapshot('r').Codex.compactionCount, 0)
})

test('quota provider visibility helpers parse, toggle, and filter safely', async () => {
  const {
    parseHiddenQuotaProviders,
    setQuotaProviderVisible,
    filterActiveQuotaProviders
  } = await import('../src/usageFormat.ts')

  assert.deepEqual(parseHiddenQuotaProviders(null), {})
  assert.deepEqual(parseHiddenQuotaProviders('not-json'), {})
  assert.deepEqual(parseHiddenQuotaProviders('{"Volcengine":true,"Codex":false,"Unknown":true}'), { Volcengine: true })
  assert.deepEqual(parseHiddenQuotaProviders('["Volcengine","Claude","Bogus"]'), { Volcengine: true, Claude: true })

  let hidden = {}
  hidden = setQuotaProviderVisible(hidden, 'Volcengine', false)
  assert.deepEqual(hidden, { Volcengine: true })
  hidden = setQuotaProviderVisible(hidden, 'Codex', false)
  assert.deepEqual(hidden, { Volcengine: true, Codex: true })
  hidden = setQuotaProviderVisible(hidden, 'Codex', true)
  assert.deepEqual(hidden, { Volcengine: true })

  const enabled = { Codex: true, Claude: true, Antigravity: true, Volcengine: true }
  assert.deepEqual(filterActiveQuotaProviders(enabled, hidden), ['Codex', 'Claude', 'Antigravity'])
  assert.deepEqual(
    filterActiveQuotaProviders(enabled, { Codex: true, Claude: true, Antigravity: true, Volcengine: true }),
    []
  )
  assert.deepEqual(
    filterActiveQuotaProviders({ Codex: false, Claude: true, Antigravity: true, Volcengine: true }, { Volcengine: true }),
    ['Claude', 'Antigravity']
  )
})

test('baga multi-cockpit workspace separates groups with structured online state and supports settings save/clear', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const path = (await import('node:path')).default

  const multi = parseBagaWorkspace({
    cockpits: [
      {
        name: '天天向上',
        instances: [{
          id: 'a1',
          display_name: '20套餐',
          online: true,
          enabled: 1,
          quota: { snapshot_at: 1000, windows: { five_hour: { used_ratio: 0.03, resets_at: 2000 } } }
        }]
      },
      {
        name: 'daoping',
        instances: [{
          id: 'a2',
          display_name: 'cw139-1',
          online: false,
          enabled: 1,
          quota: { snapshot_at: 1000, windows: { seven_day: { used_ratio: 0.01, resets_at: 9000 } } }
        }]
      }
    ]
  }, 1000000)

  assert.equal(multi.cockpit, '')
  assert.equal(multi.account, '2 个账号')
  assert.equal(multi.online, true)
  assert.deepEqual(multi.groups.map(g => ({ name: g.name, online: g.online })), [
    { name: '天天向上 / 20套餐', online: true },
    { name: 'daoping / cw139-1', online: false }
  ])

  const dir = mkdtempSync(path.join(tmpdir(), 'omh-baga-cfg-'))
  try {
    const repoCfg = path.join(dir, 'baga.config.json')
    const cacheFile = path.join(dir, 'userData', 'baga-config.json')
    writeFileSync(repoCfg, JSON.stringify({ baseUrl: 'https://legacy.example', username: 'old', password: 'secret' }))
    const opts = { configPaths: [repoCfg], cacheFile, env: {} }

    const initialStatus = getBagaConfigStatus(opts)
    assert.equal(initialStatus.configured, true)
    assert.equal(initialStatus.source, 'file')
    assert.equal('password' in initialStatus, false)

    // Only the same site and account can reuse a saved password.
    for (const [baseUrl, username] of [['https://new.example', 'old'], ['https://legacy.example', 'other']]) {
      assert.throws(() => saveBagaConfig(cacheFile, { baseUrl, username, password: '' }, opts), /重新输入密码/)
    }
    saveBagaConfig(cacheFile, { baseUrl: 'https://legacy.example/', username: 'old', password: '' }, opts)
    assert.equal(resolveBagaConfig(opts).password, 'secret')
    saveBagaConfig(cacheFile, { baseUrl: 'https://new.example/', username: 'lin', password: 'new-secret' }, opts)
    const afterSave = resolveBagaConfig(opts)
    assert.deepEqual(afterSave, { baseUrl: 'https://new.example', username: 'lin', password: 'new-secret' })
    assert.equal(getBagaConfigStatus(opts).source, 'settings')

    // Clearing config stays disconnected even though legacy repo file still exists.
    clearBagaConfig(cacheFile)
    assert.equal(resolveBagaConfig(opts), null)
    assert.equal(getBagaConfigStatus(opts).configured, false)

    // Disconnecting clears previously cached ready quota instead of leaving a stale card.
    let available = true
    const quotaStore = createAgentQuota({
      binary: () => '',
      env: async () => ({}),
      bagaClient: {
        read: async () => (available ? multi : { state: 'unavailable', message: '未配置' })
      }
    })
    assert.equal((await quotaStore.readOne('Claude', true)).state, 'ready')
    available = false
    const afterDisconnect = await quotaStore.readOne('Claude', true)
    assert.equal(afterDisconnect.state, 'unavailable')
    assert.equal(afterDisconnect.stale, undefined)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readAgyQuota prefers `agy usage --json` and falls back to `-p /usage` only on older CLIs', async () => {
  const usageJson = JSON.stringify({
    conversation_id: '', status: 'SUCCESS', num_turns: 0,
    command: { name: 'usage', data: { groups: [
      { name: 'Gemini Models', buckets: [{ id: 'gemini-5h', window: '5h', remaining_fraction: 0.9 }] }
    ] } }
  })

  // Modern agy: single `usage --json` invocation, no `-p /usage` session or `--version` probe.
  const calls1 = []
  const state1 = {}
  const r1 = await readAgyQuota('agy', {}, state1, async (_exe, args) => {
    calls1.push(args)
    return { stdout: usageJson, stderr: '', code: 0, timedOut: false }
  })
  assert.equal(r1.state, 'ready')
  assert.deepEqual(calls1, [['usage', '--json']])
  assert.equal(state1.subcommandUnsupported, undefined)

  // Older agy without `usage` subcommand: caches fallback and uses `--version` + `-p /usage`.
  const calls2 = []
  const state2 = {}
  const r2 = await readAgyQuota('agy', {}, state2, async (_exe, args) => {
    calls2.push(args)
    if (args[0] === 'usage') return { stdout: '', stderr: 'Error: unknown command "usage" for "agy"', code: 1, timedOut: false }
    if (args[0] === '--version') return { stdout: 'agy 1.2.0\n', stderr: '', code: 0, timedOut: false }
    return { stdout: usageJson, stderr: '', code: 0, timedOut: false }
  })
  assert.equal(r2.state, 'ready')
  assert.equal(state2.subcommandUnsupported, true)
  assert.deepEqual(calls2, [
    ['usage', '--json'],
    ['--version'],
    ['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s']
  ])
})

test('runInProcessGroup terminates lingering grandchild processes when the parent exits', { skip: process.platform === 'win32' }, async () => {
  const script = `
    const { spawn } = require('node:child_process');
    const grand = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    process.stdout.write(String(grand.pid) + '\\n');
    process.exit(0);
  `
  const res = await runInProcessGroup(process.execPath, ['-e', script], { timeout: 5000 })
  const grandPid = Number(res.stdout.trim())
  assert.ok(Number.isInteger(grandPid) && grandPid > 1)
  // Give the kernel a brief moment to reap the SIGTERM'd grandchild.
  let alive = true
  for (let i = 0; i < 20; i++) {
    try {
      process.kill(grandPid, 0)
      await new Promise(r => setTimeout(r, 50))
    } catch {
      alive = false
      break
    }
  }
  if (alive) {
    try { process.kill(grandPid, 'SIGKILL') } catch {}
  }
  assert.equal(alive, false, 'grandchild process in the same process group should be terminated')
})

test('agy never starts a print session for malformed output, transient failures or ambiguous help', async () => {
  for (const result of [
    { code: 0, stdout: '{}' },
    { code: 1, stderr: 'network error\nUsage: agy usage [flags]' },
    { code: 1, stderr: 'unrecognized account' },
    { code: 1, stderr: 'unknown command "other"' },
    { code: null, timedOut: true, stderr: 'unknown command "usage"' }
  ]) {
    const calls = []
    const state = {}
    const reading = await readAgyQuota('agy', {}, state, async (_, args) => {
      calls.push(args[0])
      if (args[0] === '--version') return { stdout: 'agy 1.2.0', code: 0 }
      return { stdout: '', stderr: '', ...result }
    })
    assert.deepEqual(calls, ['usage'])
    assert.equal(reading.state, 'error')
    assert.equal(state.subcommandUnsupported, undefined)
  }
})

for (const scenario of ['exit', 'timeout', 'inherited pipes']) {
  test('quota reaps a SIGTERM-resistant grandchild after ' + scenario, { skip: process.platform === 'win32' }, async () => {
    const grandchild = `
      process.on('SIGTERM', () => {})
      process.send('ready')
      setTimeout(() => process.exit(), 10000)
    `
    const script = `
      const { spawn } = require('node:child_process')
      const output = ${scenario === 'inherited pipes' ? "'inherit'" : "'ignore'"}
      const grand = spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], {
        stdio: ['ignore', output, output, 'ipc']
      })
      grand.once('message', () => {
        process.stdout.write(String(grand.pid), () => {
          if (${scenario !== 'timeout'}) process.exit(0)
        })
      })
    `
    const res = await runInProcessGroup(process.execPath, ['-e', script], { timeout: scenario === 'timeout' ? 1000 : 3500 })
    const pid = Number(res.stdout)
    assert.ok(Number.isInteger(pid) && pid > 1)
    try {
      assert.equal(res.timedOut, scenario === 'timeout')
      for (let i = 0; i < 50; i++) {
        try { process.kill(pid, 0) } catch (error) {
          assert.equal(error.code, 'ESRCH')
          return
        }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      assert.fail('grandchild survived escalation')
    } finally {
      try { process.kill(pid, 'SIGKILL') } catch {}
    }
  })
}
