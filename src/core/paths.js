// 运行期目录：面板里能改的那些路径在这里统一解析。
// 默认值分两套：
//   1. 宿主（host.js）启动/保存后调用 setRuntimePaths(cfg) —— 没填的项落到 <aurabot 家目录> 下（非 C 盘优先）；
//   2. 没调用过（单测直接 import 模块）—— 沿用老位置（数据目录），保证既有行为和测试不变。

import { join } from 'node:path'
import { aurabotRoot, dataDir } from './store.js'

let active = false
const state = {
  workspace: '',
  defaultWorkspace: '',
  modules: '',
  local: '',
  backup: '',
  imagegen: '',
  song: '',
}

/** 宿主加载/保存配置后调用：把面板里的目录设置解析成最终路径。 */
export function setRuntimePaths(cfg = {}) {
  active = true
  const root = aurabotRoot()
  state.workspace = String(cfg.workspaceDir || '').trim() || join(root, 'qq-chats')
  state.defaultWorkspace = String(cfg.defaultWorkspaceDir || '').trim() || join(root, 'default-workspace')
  state.modules = String(cfg.modulesDir || '').trim() || dataDir('modules')
  state.local = String(cfg.localDir || '').trim() || dataDir('local')
  state.backup = String(cfg.backup?.dir || '').trim() || join(root, 'backups')
  state.imagegen = String(cfg.imageGen?.dir || '').trim() || join(root, 'imagegen')
  state.song = String(cfg.song?.root || '').trim() || join(root, 'rvc')
}

export const qqWorkspaceDir = () => (active ? state.workspace : '')
export const defaultWorkspaceDir = () => (active ? state.defaultWorkspace : join(aurabotRoot(), 'default-workspace'))
export const modulesDir = () => (active ? state.modules : dataDir('modules'))
export const localDir = () => (active ? state.local : dataDir('local'))
export const backupsDir = () => (active ? state.backup : dataDir('backups'))
export const imageGenDir = () => (active ? state.imagegen : dataDir('imagegen'))
export const songRootDir = () => (active ? state.song : join(aurabotRoot(), 'rvc'))

/** 面板里「恢复默认」用的建议路径。 */
export const defaultPaths = () => {
  const root = aurabotRoot()
  return {
    workspaceDir: join(root, 'qq-chats'),
    defaultWorkspaceDir: join(root, 'default-workspace'),
    backupDir: join(root, 'backups'),
    imageGenDir: join(root, 'imagegen'),
    songRoot: join(root, 'rvc'),
    ffmpegPath: join(root, 'ffmpeg', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
  }
}
