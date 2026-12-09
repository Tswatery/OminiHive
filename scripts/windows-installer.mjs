import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkg = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))

/** NSIS VIProductVersion needs four numeric parts; 0.4.0-beta -> 0.4.0.0. */
export function numericVersion(version) {
  const clean = String(version || '0.0.0').replace(/^v/i, '').split('-')[0]
  const parts = clean.split('.').map(n => Number.parseInt(n, 10))
  while (parts.length < 4) parts.push(0)
  return parts.slice(0, 4).map(n => Number.isFinite(n) && n >= 0 ? n : 0).join('.')
}

/**
 * Build a per-user NSIS installer. Installing under LOCALAPPDATA avoids UAC and keeps the
 * in-app updater (which replaces the app folder) writable for normal users.
 */
export function buildNsisScript({
  appDir,
  outFile,
  version,
  icon = '',
  installDir = '$LOCALAPPDATA\\Programs\\OminiHive',
  appExe = 'OminiHive.exe'
} = {}) {
  const iconLines = icon && existsSync(icon)
    ? `Icon "${icon}"
UninstallIcon "${icon}"
!define MUI_ICON "${icon}"
!define MUI_UNICON "${icon}"
`
    : ''
  return `Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"

!define APP_NAME "OminiHive"
!define APP_VERSION "${version}"
!define APP_VERSION_NUMERIC "${numericVersion(version)}"
!define APP_SOURCE "${appDir}"
${iconLines}
Name "OminiHive ${version}"
OutFile "${outFile}"
InstallDir "${installDir}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
SetCompressorDictSize 64
BrandingText "OminiHive"

VIProductVersion "\${APP_VERSION_NUMERIC}"
VIAddVersionKey "ProductName" "OminiHive"
VIAddVersionKey "CompanyName" "OminiHive"
VIAddVersionKey "FileDescription" "OminiHive Installer"
VIAddVersionKey "FileVersion" "\${APP_VERSION_NUMERIC}"
VIAddVersionKey "ProductVersion" "\${APP_VERSION}"
VIAddVersionKey "LegalCopyright" ""

!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\\${appExe}"
!define MUI_FINISHPAGE_RUN_TEXT "启动 OminiHive"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Section "OminiHive" SEC_MAIN
  SectionIn RO
  SetShellVarContext current
  nsExec::ExecToStack 'cmd /c tasklist /FI "IMAGENAME eq ${appExe}" /NH | find /I "${appExe}"'
  Pop $0
  Pop $1
  \${If} $0 == 0
    MessageBox MB_OK|MB_ICONEXCLAMATION "OminiHive 正在运行，请先退出应用再安装。"
    Abort
  \${EndIf}

  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r "\${APP_SOURCE}\\*"
  WriteUninstaller "$INSTDIR\\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\\OminiHive"
  CreateShortCut "$SMPROGRAMS\\OminiHive\\OminiHive.lnk" "$INSTDIR\\${appExe}"
  CreateShortCut "$DESKTOP\\OminiHive.lnk" "$INSTDIR\\${appExe}"

  WriteRegStr HKCU "Software\\OminiHive" "Install_Dir" "$INSTDIR"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "DisplayName" "OminiHive"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "DisplayVersion" "\${APP_VERSION}"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "Publisher" "OminiHive"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "UninstallString" '"$INSTDIR\\Uninstall.exe"'
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "NoModify" 1
  WriteRegDWORD HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$INSTDIR\\Uninstall.exe"
  RMDir /r "$INSTDIR"
  Delete "$SMPROGRAMS\\OminiHive\\OminiHive.lnk"
  RMDir "$SMPROGRAMS\\OminiHive"
  Delete "$DESKTOP\\OminiHive.lnk"
  DeleteRegKey HKCU "Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\OminiHive"
  DeleteRegKey HKCU "Software\\OminiHive"
SectionEnd
`
}

export function findMakensis({ env = process.env, platform = process.platform } = {}) {
  const explicit = String(env.MAKENSIS || '').trim()
  if (explicit && existsSync(explicit)) return explicit
  if (platform === 'win32') {
    for (const candidate of [
      'C:\\Program Files (x86)\\NSIS\\makensis.exe',
      'C:\\Program Files\\NSIS\\makensis.exe'
    ]) {
      if (existsSync(candidate)) return candidate
    }
  }
  return 'makensis'
}

export function buildWindowsInstaller({
  appDir = path.join(root, 'release', 'OminiHive-win32-x64'),
  outFile = path.join(root, 'release', `OminiHive-v${pkg.version}-win32-x64-Setup.exe`),
  version = pkg.version,
  icon = path.join(root, 'assets', 'OminiHive.ico'),
  scriptFile = path.join(root, 'release', 'OminiHive-installer.nsi'),
  makensis
} = {}) {
  if (!existsSync(path.join(appDir, 'OminiHive.exe'))) throw Error('找不到 Windows 打包目录: ' + appDir)
  const script = buildNsisScript({ appDir, outFile, version, icon })
  writeFileSync(scriptFile, script, 'utf8')
  const bin = makensis || findMakensis()
  execFileSync(bin, [scriptFile], { cwd: root, stdio: 'inherit' })
  return outFile
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.platform !== 'win32') throw Error('Windows 安装包需要在 Windows 上构建')
  const output = buildWindowsInstaller()
  console.log('\n✓ Windows 安装包已生成: ' + output)
}
