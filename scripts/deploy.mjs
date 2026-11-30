// 一条命令完成「自检 → 备份 → 复制 → 加载测试 → 失败回滚」。
// 目的：把「改完直接丢进去、加载炸了才发现」这条路堵死。
// 用法：node scripts/deploy.mjs <目标目录> [源目录]
import { readFileSync, writeFileSync, existsSync, mkdirSync, cpSync, rmSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { execFileSync } from 'node:child_process'

const target = process.argv[2]
const source = resolve(process.argv[3] || '.')
if (!target) {
  console.error('用法: node scripts/deploy.mjs <目标目录> [源目录]')
  process.exit(2)
}
const dst = resolve(target)

function sh(cmd, args) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

// 1) 自检
console.log('[1/4] 自检源目录')
console.log(sh(process.execPath, [join(source, 'scripts', 'preflight.mjs'), source]).trim())

// 2) 备份现有副本
const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
const backup = `${dst}.bak-${stamp}`
let hadOld = existsSync(dst)
if (hadOld) {
  console.log(`[2/4] 备份现有副本 -> ${backup}`)
  cpSync(dst, backup, { recursive: true })
} else {
  console.log('[2/4] 目标不存在，全新部署')
}

// 3) 复制（只带运行需要的）
const keep = ['lib', 'cordis.patch.yml', 'package.json', 'icon.png', 'assets', 'README.md', 'README.zh.md', 'LICENSE']
console.log('[3/4] 复制 ' + keep.filter((f) => existsSync(join(source, f))).join(', '))
mkdirSync(dst, { recursive: true })
for (const item of keep) {
  const from = join(source, item)
  if (!existsSync(from)) continue
  const to = join(dst, item)
  rmSync(to, { recursive: true, force: true })
  cpSync(from, to, { recursive: true })
}

// 4) 加载测试：真把模块 import 一遍，捕获顶层语法/引用错误
console.log('[4/4] 加载测试')
const probe = join(dst, '.load-probe.mjs')
writeFileSync(
  probe,
  `import { pathToFileURL } from 'node:url'
const mod = await import(pathToFileURL(${JSON.stringify(join(dst, 'lib', 'index.js'))}).href)
const need = ['name', 'inject', 'apply']
const missing = need.filter((k) => !(k in mod))
if (missing.length) throw new Error('缺少导出：' + missing.join(', '))
console.log('  ok    exports: ' + Object.keys(mod).join(','))
console.log('  ok    inject: ' + JSON.stringify(mod.inject))
`,
  'utf8',
)

let ok = true
try {
  console.log(sh(process.execPath, [probe]).trim())
} catch (error) {
  ok = false
  const detail = `${error.stdout || ''}${error.stderr || ''}`.trim().split('\n').slice(0, 6).join('\n')
  console.log(`  FAIL  模块加载不了：\n${detail}`)
} finally {
  rmSync(probe, { force: true })
}

if (!ok) {
  if (hadOld) {
    rmSync(dst, { recursive: true, force: true })
    cpSync(backup, dst, { recursive: true })
    console.log(`\n已回滚到 ${backup}`)
  } else {
    rmSync(dst, { recursive: true, force: true })
    console.log('\n已删除失败的部署')
  }
  process.exit(1)
}

console.log(`\n部署通过，${dst}\n改动要在 DSH 里重载或重启后才生效。`)
if (hadOld) console.log(`回滚：Remove-Item "${dst}" -Recurse -Force; Rename-Item "${backup}" "${dst}"`)