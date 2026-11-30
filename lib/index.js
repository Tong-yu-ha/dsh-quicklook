/**
 * dsh-quicklook — host half.
 *
 * 全局热键 → helper 截取当前前台窗口 → 把截图连同窗口标题/进程名/路径
 * 作为一条用户消息追加进当前会话，并把 DSH 窗口拉到前台。
 *
 * 依赖宿主服务：tools / sessions / attachments
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, openSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const name = 'quicklook'
export const Config = undefined
export const inject = ['sessions', 'attachments', 'tools', 'sessionController']

const here = dirname(fileURLToPath(import.meta.url))
const helperScript = join(here, 'helper.ps1')

const BASE = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'dsh-quicklook')
  : join(homedir(), 'AppData', 'Local', 'dsh-quicklook')
const SHOT_DIR = join(BASE, 'shots')
const LOG_FILE = join(BASE, 'plugin.log')
const CONFIG_FILE = join(BASE, 'config.json')

/** User-editable settings, persisted next to the logs. */
function loadConfig() {
  try {
    if (!existsSync(CONFIG_FILE)) return {}
    const parsed = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

function saveConfig(patch) {
  try {
    if (!existsSync(BASE)) mkdirSync(BASE, { recursive: true })
    const next = { ...loadConfig(), ...patch }
    writeFileSync(CONFIG_FILE, `${JSON.stringify(next, null, 2)}\n`, 'utf8')
    return true
  } catch (error) {
    log(`config save failed: ${error && error.message}`)
    return false
  }
}

const DEFAULTS = {
  hotkey: 'Ctrl+Shift+Q',
  autoSend: true,
  // null = 按窗口场景自动挑一句；字符串 = 每张都用这句；
  // '甲|乙|丙' 或数组 = 每次随机挑一句；'' = 不发问句，只发图。
  presetQuestion: null,
  includeProcess: true,
  activateWindow: true,
  pollMs: 800,
  // 'screen' = whole virtual desktop; 'window' = just the foreground window.
  captureMode: 'screen',
  // 每次截图开一个新会话（默认关闭：新会话没有上下文，没法接着追问）。
  newSessionEachTime: false,
}

function log(msg) {
  try {
    const line = `${new Date().toISOString()}  ${msg}\n`
    if (!existsSync(BASE)) mkdirSync(BASE, { recursive: true })
    writeFileSync(LOG_FILE, line, { flag: 'a' })
  } catch {}
}

const PS_EXE = process.env.SystemRoot
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe'

let helperChild = null
/** Session the user last typed into; the plugin delivers shots there. */
let activeSessionId = null

function startHelper(hotkey, mode) {
  try {
    if (!existsSync(BASE)) mkdirSync(BASE, { recursive: true })
    let errFd = 'ignore'
    try {
      errFd = openSync(join(BASE, 'helper-spawn.log'), 'a')
    } catch {}
    // NOTE: detached must stay false. With DETACHED_PROCESS, PowerShell 5.1 has no
    // console and the script exits immediately after starting (verified 2026-11-30).
    const child = spawn(
      PS_EXE,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helperScript, '-Hotkey', hotkey, '-Mode', String(mode || 'screen')],
      { stdio: ['ignore', errFd, errFd], windowsHide: true },
    )
    child.on('error', (error) => log(`helper spawn error: ${error && error.message}`))
    child.on('exit', (code, signal) => log(`helper exited code=${code} signal=${signal}`))
    child.unref()
    helperChild = child
    log(`helper spawned pid=${child.pid} hotkey=${hotkey} ps=${PS_EXE}`)
    return true
  } catch (error) {
    log(`helper spawn failed: ${error && error.message}`)
    return false
  }
}

function restartHelper(hotkey, mode) {
  try {
    if (helperChild) helperChild.kill()
  } catch {}
  helperChild = null
  log(`helper restart requested, hotkey=${hotkey}`)
  return startHelper(hotkey, mode)
}

function activateDsh() {
  // Windows refuses SetForegroundWindow from a background process. The standard
  // workaround is to attach our input queue to the current foreground thread,
  // raise the window, then detach.
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    [
      "Add-Type -Namespace QL2 -Name W -MemberDefinition '",
      "[DllImport(\"user32.dll\")] public static extern IntPtr GetForegroundWindow();",
      "[DllImport(\"user32.dll\")] public static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);",
      "[DllImport(\"kernel32.dll\")] public static extern uint GetCurrentThreadId();",
      "[DllImport(\"user32.dll\")] public static extern bool AttachThreadInput(uint a, uint b, bool f);",
      "[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr h);",
      "[DllImport(\"user32.dll\")] public static extern bool BringWindowToTop(IntPtr h);",
      "[DllImport(\"user32.dll\")] public static extern bool ShowWindow(IntPtr h, int n);",
      "[DllImport(\"user32.dll\")] public static extern bool IsIconic(IntPtr h);",
      "'",
    ].join(' '),
    "$p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.ProcessName -like '*DeepSeek*' } | Select-Object -First 1",
    'if ($p) {',
    '  $h = $p.MainWindowHandle',
    '  $fg = [QL2.W]::GetForegroundWindow()',
    '  $fgTid = [QL2.W]::GetWindowThreadProcessId($fg, [IntPtr]::Zero)',
    '  $myTid = [QL2.W]::GetCurrentThreadId()',
    '  [void][QL2.W]::AttachThreadInput($myTid, $fgTid, $true)',
    '  if ([QL2.W]::IsIconic($h)) { [void][QL2.W]::ShowWindow($h, 9) }',
    '  [void][QL2.W]::BringWindowToTop($h)',
    '  [void][QL2.W]::SetForegroundWindow($h)',
    '  [void][QL2.W]::AttachThreadInput($myTid, $fgTid, $false)',
    '}',
  ].join('; ')
  try {
    const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      stdio: 'ignore',
      windowsHide: true,
    })
    child.unref()
  } catch (error) {
    log(`activate failed: ${error && error.message}`)
  }
}

function pickSession(ctx) {
  try {
    if (activeSessionId) {
      try {
        const s = ctx.sessions.get(activeSessionId)
        if (s) return s
      } catch {}
    }
    const list = ctx.sessions.list()
    if (!Array.isArray(list) || list.length === 0) return null
    // Prefer the session with the newest event: list() order is creation order,
    // not "the one the user is looking at".
    let best = null
    let bestTime = -1
    for (const s of list) {
      try {
        const seq = typeof s.seq === 'number' ? s.seq : 0
        if (seq <= 0) continue
        const last = s.eventAt(seq - 1)
        const t = last && typeof last.time === 'number' ? last.time : 0
        if (t > bestTime) {
          bestTime = t
          best = s
        }
      } catch {}
    }
    if (best) return best
    return list[list.length - 1]
  } catch (error) {
    log(`sessions.list failed: ${error && error.message}`)
    return null
  }
}

function readLastShot() {
  try {
    const p = join(SHOT_DIR, 'shot.json')
    if (!existsSync(p)) return null
    const meta = JSON.parse(readFileSync(p, 'utf8'))
    return {
      file: meta.file,
      bytes: meta.bytes,
      title: meta.title,
      process: meta.process,
      time: meta.time,
    }
  } catch {
    return null
  }
}

function createSession(ctx) {
  try {
    const id = `session-${randomUUID()}`
    const session = ctx.sessions.create(id, { meta: { cwd: process.cwd() } })
    log(`created new session ${id}`)
    return session
  } catch (error) {
    log(`sessions.create failed (${error && error.message}), falling back to the active session`)
    return pickSession(ctx)
  }
}

// 按窗口场景挑问法，免得每张截图都是同一句话、像机器人复读。
const ASK_POOLS = [
  {
    match: /github|pull request|issue|compare|commit|仓库|提交|合并/i,
    asks: [
      '这页仓库 / PR 还有哪里没弄好？',
      '帮我看看这块进度差什么',
      '这页面上有什么该改的？',
      '照这个状态，下一步该点哪？',
    ],
  },
  {
    match: /error|error code|fail|exception|traceback|denied|refused|报错|错误|失败|异常|拒绝/i,
    asks: [
      '这段报错到底在说什么？',
      '帮我定位这个错误，怎么修',
      '是哪一步挂了？',
      '这提示我该改哪儿？',
    ],
  },
  {
    match: /\.xlsx|\.docx|\.pptx|\.pdf|excel|word|powerpoint|文档|表格|幻灯片/i,
    asks: [
      '这份文档有什么要改的？',
      '帮我看看这个表格对不对',
      '这页内容讲清楚了吗？',
    ],
  },
  {
    match: /explorer|资源管理器|文件夹|目录|program files/i,
    asks: [
      '这个目录结构有什么问题？',
      '我该在这里找什么？',
      '这些文件有该清的吗？',
    ],
  },
  {
    match: /vscode|visual studio code|terminal|powershell|cmd\.exe|windows terminal|终端|控制台/i,
    asks: [
      '这段输出有什么问题？',
      '帮我看看这个堆栈',
      '这行命令跑对了吗？',
    ],
  },
  {
    match: /deepseek|harness|chat|conversation|对话|会话/i,
    asks: [
      '我这段话问清楚了吗？',
      '帮我看看这个对话有没有跑偏',
      '这轮回答哪里不对？',
    ],
  },
]

const FALLBACK_ASKS = [
  '这个界面有什么问题？',
  '屏幕上这块，我该注意什么？',
  '现在这画面，你怎么看？',
  '这界面哪里不对劲？',
  '我要是不说，你能看出几个问题？',
  '重点在哪，帮我指出来',
  '这块有没有该改的地方？',
  '接下来该点哪儿？',
]

let lastAsk = ''

function pickAsk(meta, cfg) {
  const raw = cfg.presetQuestion
  let pool
  if (Array.isArray(raw)) {
    pool = raw.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim())
  } else if (typeof raw === 'string') {
    const text = raw.trim()
    if (!text) return '' // 明确置空 = 不发问句
    pool = text.includes('|') ? text.split('|').map((s) => s.trim()).filter(Boolean) : [text]
  }
  if (!pool || !pool.length) {
    const haystack = `${meta.title || ''} ${meta.process || ''} ${meta.processPath || ''}`
    const hit = ASK_POOLS.find((p) => p.match.test(haystack))
    pool = hit ? hit.asks : FALLBACK_ASKS
  }
  let ask = pool[Math.floor(Math.random() * pool.length)]
  if (pool.length > 1 && ask === lastAsk) {
    ask = pool[(pool.indexOf(ask) + 1) % pool.length]
  }
  lastAsk = ask
  return ask.replace(/\{title\}/g, meta.title || '').replace(/\{process\}/g, meta.process || '')
}

function composeText(meta, cfg) {
  const lines = []
  if (meta.title) lines.push(`窗口：${meta.title}`)
  if (cfg.includeProcess && meta.process) {
    const bits = [meta.process]
    if (meta.pid) bits.push(`pid ${meta.pid}`)
    lines.push(`进程：${bits.join('  ')}`)
  }
  if (cfg.includeProcess && meta.processPath) lines.push(`路径：${meta.processPath}`)
  const ask = pickAsk(meta, cfg)
  if (ask) {
    lines.push('---')
    lines.push(ask)
  }
  return lines.join('\n')
}

async function handleShot(ctx, cfg, jsonPath) {
  const raw = readFileSync(jsonPath, 'utf8')
  const meta = JSON.parse(raw)
  const jpgPath = join(SHOT_DIR, meta.file)
  if (!existsSync(jpgPath)) {
    log(`image missing: ${meta.file}`)
    return
  }

  const b64 = readFileSync(jpgPath).toString('base64')

  let content = [{ type: 'text', text: composeText(meta, cfg) }]
  if (ctx.attachments && typeof ctx.attachments.admitPromptContent === 'function') {
    try {
      const admitted = await ctx.attachments.admitPromptContent([
        { type: 'image', data: b64, mediaType: 'image/jpeg' },
      ])
      content = [...admitted, { type: 'text', text: composeText(meta, cfg) }]
    } catch (error) {
      log(`admitPromptContent failed: ${error && error.message}`)
      content = [{ type: 'text', text: `${composeText(meta, cfg)}\n（图片未能附加：${error && error.code}）` }]
    }
  }

  const session = cfg.newSessionEachTime ? createSession(ctx) : pickSession(ctx)
  if (!session) {
    log('no session available, shot dropped')
    return
  }

  try {
    await ctx.sessionController.prompt(
      {
        requestId: `quicklook-${randomUUID()}`,
        sessionId: session.id,
        mode: 'queue',
        content,
        clientTimeZone: 'Asia/Shanghai',
      },
      AbortSignal.timeout(20000),
    )
    log(`prompt delivered to ${session.id}: ${meta.file}  title=${meta.title}`)
  } catch (error) {
    log(`prompt failed: ${error && error.message}; falling back to session.append`)
    try {
      session.append(
        'user/message',
        { role: 'user', content, source: { kind: 'user' }, id: randomUUID() },
        { surfaceOp: 'append' },
      )
      log(`appended (fallback) to ${session.id}: ${meta.file}`)
    } catch (inner) {
      log(`append fallback failed: ${inner && inner.message}`)
    }
  }

  if (cfg.activateWindow) activateDsh()
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...loadConfig(), ...(config || {}) }

  // Track which conversation the user is actually typing in.
  ctx.on(
    'session/event',
    (session, event) => {
      try {
        if (
          event &&
          event.type === 'user/message' &&
          event.data &&
          event.data.source &&
          event.data.source.kind === 'user' &&
          session &&
          session.id
        ) {
          activeSessionId = session.id
        }
      } catch {}
    },
    'quicklook: track active session',
  )

  if (!existsSync(SHOT_DIR)) {
    try { mkdirSync(SHOT_DIR, { recursive: true }) } catch {}
  }

  let lastStamp = 0
  try {
    const p = join(SHOT_DIR, 'shot.json')
    if (existsSync(p)) lastStamp = statSync(p).mtimeMs
  } catch {}

  let timer = null
  let disposed = false

  const tick = async () => {
    if (disposed) return
    // A killed or crashed helper would otherwise leave the hotkey dead.
    if (helperChild && helperChild.exitCode !== null && !disposed) {
      log(`helper is gone (exitCode=${helperChild.exitCode}), respawning`)
      startHelper(cfg.hotkey, cfg.captureMode)
    }
    try {
      const jsonPath = join(SHOT_DIR, 'shot.json')
      if (!existsSync(jsonPath)) return
      const stamp = statSync(jsonPath).mtimeMs
      if (stamp <= lastStamp) return
      lastStamp = stamp
      await handleShot(ctx, cfg, jsonPath)
    } catch (error) {
      log(`tick error: ${error && error.message}`)
    }
  }

  const started = startHelper(cfg.hotkey, cfg.captureMode)
  log(`quicklook applied, helper=${started}`)

  const tools = ctx.tools
  if (tools && typeof tools.register === 'function') {
    try {
      tools.register({
        name: 'quicklook_status',
        description:
          'dsh-quicklook 自检：显示当前热键、helper 进程是否存活、截图目录与最近一次截图的窗口信息。在热键没反应时先调这个。',
        parameters: { type: 'object', properties: {} },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render(_args, value) {
            const v = value || {}
            const lines = [
              `热键：${v.hotkey || '?'}`,
              `helper：${v.helperRunning ? `运行中 (pid ${v.helperPid})` : '未运行'}`,
              `截图目录：${v.shotDir || '?'}`,
            ]
            if (v.lastShot) {
              lines.push(
                `最近截图：${v.lastShot.file}（${Math.round((v.lastShot.bytes || 0) / 1024)} KB）`,
                `　窗口：${v.lastShot.title || '?'}`,
                `　进程：${v.lastShot.process || '?'}`,
              )
            } else {
              lines.push('最近截图：无')
            }
            return [{ type: 'text', text: lines.join('\n') }]
          },
        },
        execute: async () => ({
          hotkey: cfg.hotkey,
          helperRunning: Boolean(helperChild && helperChild.exitCode === null),
          helperPid: helperChild ? helperChild.pid : null,
          shotDir: SHOT_DIR,
          lastShot: readLastShot(),
        }),
      })

      tools.register({
        name: 'quicklook_config',
        description:
          '读写 dsh-quicklook 配置。不带参数返回当前配置；带 key 返回该项；带 key+value 写入（改 hotkey 会自动重启 helper）。可用键：hotkey / presetQuestion / includeProcess / activateWindow / pollMs。presetQuestion 不写=按窗口场景自动挑一句；固定字符串=每张都一样；用 | 分隔多句=每次随机；空字符串=只发图不发问句。',
        parameters: {
          type: 'object',
          properties: {
            key: { type: 'string', description: '配置键，如 hotkey、presetQuestion' },
            value: { type: 'string', description: '要写入的值；省略则只读取' },
          },
        },
        output: {
          schema: { type: 'object', additionalProperties: true },
          render(_args, value) {
            const v = value || {}
            if (v.config) {
              return [
                {
                  type: 'text',
                  text: `当前配置（文件 ${v.file}）：\n${Object.entries(v.config)
                    .map(([k, val]) => `  ${k} = ${JSON.stringify(val)}`)
                    .join('\n')}`,
                },
              ]
            }
            if (v.ok) {
              return [{ type: 'text', text: `已写入 ${v.key} = ${JSON.stringify(v.value)}${v.restarted ? '，helper 已重启' : ''}` }]
            }
            if (v.error) return [{ type: 'text', text: `失败：${v.error}` }]
            return [{ type: 'text', text: JSON.stringify(v) }]
          },
        },
        execute: async (args) => {
          const key = args && args.key
          const value = args && args.value
          if (!key) {
            return { config: { ...cfg }, file: CONFIG_FILE }
          }
          if (value === undefined) {
            return { [key]: cfg[key] }
          }
          const patch = {}
          patch[key] = key === 'pollMs' ? Number(value) : key === 'includeProcess' || key === 'activateWindow' ? value === 'true' || value === '1' : value
          if (!saveConfig(patch)) return { error: '写入配置文件失败' }
          cfg[key] = patch[key]
          let restarted = false
          if (key === 'hotkey') restarted = restartHelper(String(patch[key]), cfg.captureMode)
          return { ok: true, key, value: patch[key], restarted }
        },
      })
    } catch (error) {
      log(`tools.register failed: ${error && error.message}`)
    }
  } else {
    log('tools service unavailable, quicklook_status not registered')
  }

  ctx.effect(() => {
    const t = setInterval(tick, cfg.pollMs)
    log(`poll timer started (${cfg.pollMs}ms), watching ${SHOT_DIR}`)
    return () => {
      disposed = true
      clearInterval(t)
      try {
        if (helperChild) helperChild.kill()
      } catch {}
      log('quicklook disposed')
    }
  }, 'quicklook: poll timer')
}