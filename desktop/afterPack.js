// Stamps the SPR icon and name into the exe (electron-builder's own step is off because it needs symlink rights on this PC).
const path = require('path')
exports.default = async ctx => {
  const { rcedit } = await import('rcedit')
  const exe = path.join(ctx.appOutDir, ctx.packager.appInfo.productFilename + '.exe')
  await rcedit(exe, { icon: path.join(__dirname, 'build', 'icon.ico'), 'version-string': { ProductName: 'SPR Workspace', FileDescription: 'SPR Workspace', CompanyName: 'SPR India' } })
}
