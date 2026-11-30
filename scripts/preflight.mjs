// 部署前自检：把「装上就打不开」的常见死法在本地先拦一遍。
// 用法：node scripts/preflight.mjs [目标目录]，默认检查本仓库。
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

const root = resolve(process.argv[2] || '.')
const fail = []
const ok = []

function check(label, fn) {
  try {
    const note = fn()
    ok.push(`${label}${note ? ` — ${note}` : ''}`)
  } catch (error) {
    fail.push(`${label} — ${error.message}`)
  }
}

check('package.json 无 BOM', () => {
  const bytes = readFileSync(join(root, 'package.json'))
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error('UTF-8 BOM 会让 JSON.parse 直接失败')
  return '首字节正常'
})

let pkg
check('package.json 可解析', () => {
  pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  return `${pkg.name}@${pkg.version}`
})

check('入口文件存在', () => {
  const main = pkg.main || 'index.js'
  if (!existsSync(join(root, main))) throw new Error(`main 指向的 ${main} 不存在`)
  return main
})

check('图标存在', () => {
  if (!pkg.icon) return '未声明 icon（市场会回退到作者头像）'
  if (!existsSync(join(root, pkg.icon))) throw new Error(`icon 指向的 ${pkg.icon} 不存在`)
  return pkg.icon
})

check('dsh 清单字段', () => {
  if (!pkg.dsh || !pkg.dsh.manifestVersion) throw new Error('缺少 dsh.manifestVersion')
  const patch = pkg.dsh.bundle && pkg.dsh.bundle.patch
  if (!patch) throw new Error('缺少 dsh.bundle.patch')
  if (!existsSync(join(root, patch))) throw new Error(`bundle.patch 指向的 ${patch} 不存在`)
  return `manifestVersion=${pkg.dsh.manifestVersion} patch=${patch}`
})

check('files 白名单没有幽灵路径', () => {
  const missing = (pkg.files || []).filter((f) => !existsSync(join(root, f)))
  if (missing.length) throw new Error(`files 里不存在：${missing.join(', ')}`)
  return `${(pkg.files || []).length} 项全部存在`
})

check('源码没有 U+FFFD 坏字节', () => {
  const dir = join(root, 'lib')
  if (!existsSync(dir)) return '没有 lib 目录'
  const bad = []
  for (const name of readdirSync(dir)) {
    const text = readFileSync(join(dir, name), 'utf8')
    if (text.includes('\uFFFD')) bad.push(name)
  }
  if (bad.length) throw new Error(`坏字节出现在：${bad.join(', ')}`)
  return '干净'
})

for (const line of ok) console.log(`  ok    ${line}`)
for (const line of fail) console.log(`  FAIL  ${line}`)
console.log(fail.length ? `\n${fail.length} 项不通过，别装。` : '\n全部通过，可以装。')
process.exit(fail.length ? 1 : 0)