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

export const name = 'quicklook'
export const Config = undefined
export const inject = ['sessions', 'attachments', 'tools']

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
  presetQuestion: '帮我看看这个界面有什么问题',
  includeProcess: true,
  activateWindow: true,
  pollMs: 800,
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

function startHelper(hotkey) {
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
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helperScript, '-Hotkey', hotkey],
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

function restartHelper(hotkey) {
  try {
    if (helperChild) helperChild.kill()
  } catch {}
  helperChild = null
  log(`helper restart requested, hotkey=${hotkey}`)
  return startHelper(hotkey)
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
    const list = ctx.sessions.list()
    if (!Array.isArray(list) || list.length === 0) return null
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

function composeText(meta, cfg) {
  const lines = []
  if (meta.title) lines.push(`窗口：${meta.title}`)
  if (cfg.includeProcess && meta.process) {
    const bits = [meta.process]
    if (meta.pid) bits.push(`pid ${meta.pid}`)
    lines.push(`进程：${bits.join('  ')}`)
  }
  if (cfg.includeProcess && meta.processPath) lines.push(`路径：${meta.processPath}`)
  lines.push('---')
  lines.push(cfg.presetQuestion || '帮我看看这个界面有什么问题')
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

  const session = pickSession(ctx)
  if (!session) {
    log('no active session, shot dropped')
    return
  }

  try {
    session.append(
      'user/message',
      { role: 'user', content, source: { kind: 'user' } },
      { surfaceOp: 'append' },
    )
    log(`appended to session: ${meta.file}  title=${meta.title}`)
  } catch (error) {
    log(`session.append failed: ${error && error.message}`)
  }

  if (cfg.activateWindow) activateDsh()
}

export function apply(ctx, config) {
  const cfg = { ...DEFAULTS, ...loadConfig(), ...(config || {}) }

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

  const started = startHelper(cfg.hotkey)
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
          '读写 dsh-quicklook 配置。不带参数返回当前配置；带 key 返回该项；带 key+value 写入（改 hotkey 会自动重启 helper）。可用键：hotkey / presetQuestion / includeProcess / activateWindow / pollMs。',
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
          if (key === 'hotkey') restarted = restartHelper(String(patch[key]))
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