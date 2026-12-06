import test from 'node:test'
import assert from 'node:assert/strict'

test('CJK prose fences use prose rendering while real code keeps the monospace path', async () => {
  const { looksLikeProseBlock } = await import('../src/codeText.ts')

  const outline = [
    '一条命结束（检测到死亡或重开）',
    '  → 复盘：教练看死前的几帧、这条命的得分和存活时间',
    '  → 写入，分三类：',
    '     · 规则本：同一条规则被 ≥2 条命印证才转为"已确认"',
    '     · 已确认的规则（常驻，控制在约 150 token 以内）',
  ].join('\n')
  assert.equal(looksLikeProseBlock('', outline), true)
  assert.equal(looksLikeProseBlock('text', outline), true)
  assert.equal(looksLikeProseBlock('plaintext', outline), true)

  // A known code language must stay monospace even when it has Chinese comments.
  assert.equal(looksLikeProseBlock('python', '# 中文注释\nprint(1)\n'), false)
  assert.equal(looksLikeProseBlock('tsx', '// 中文说明\nconst a = 1'), false)

  // Pure code without CJK, and short CJK fragments, are not prose blocks.
  assert.equal(looksLikeProseBlock('', 'const a = 1'), false)
  assert.equal(looksLikeProseBlock('text', '中文'), false)
})
