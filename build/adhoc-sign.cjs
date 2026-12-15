// 没有 Apple 开发者证书时，对 mac 应用做 ad-hoc 签名（签名身份 "-"）。
// electron-builder 在 mac.identity 为 null 时会跳过所有签名；Apple 芯片要求代码至少有 ad-hoc 签名，
// 否则修改过的应用包无法启动。afterPack 在生成 dmg 之前执行。
const { execFileSync } = require('node:child_process')
const { join } = require('node:path')

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== 'darwin') return
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  console.log(`  • ad-hoc 签名 ${app}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
}
