/**
 * dsh-session-trash — Client half.
 *
 * Adds three surfaces and nothing else:
 *   1. a Trash icon to the Session row's hover actions;
 *   2. "Delete session" to the Session's three-dot / context menu;
 *   3. a "Trash" page in Settings with restore and permanent-delete controls.
 *
 * The bundle is plain browser JavaScript with no build step and no imports
 * beyond the loader's React. All network calls go to this plugin's own
 * owner-only same-origin routes. Follows the host's theme tokens, locale
 * service, slots, and document portal.
 */
window.__ModuleLoader__.load({
  id: 'dsh-session-trash',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const NS = 'dshSessionTrash'
    const ROUTE = '/__dsh-session-trash'
    const ICON_KEY = 'sessionTrash.trash'
    const DIALOG_TITLE_ID = 'dst-confirm-title'
    const DIALOG_DESC_ID = 'dst-confirm-desc'

    // -----------------------------------------------------------------------
    // Locale
    // -----------------------------------------------------------------------
    const EN = {
      'delete.label': 'Delete session',
      'delete.tooltip': 'Move to Trash',
      'delete.aria': 'Delete session “{title}”',
      'untitled': 'Untitled session',
      'trash.title': 'Trash',
      'trash.intro': 'Deleted sessions stay here until you restore them or delete them permanently. Restoring returns a session to its workspace with its original archive and pin state.',
      'trash.loading': 'Loading Trash…',
      'trash.working': 'Working…',
      'trash.summaryOne': '1 Trash entry · {size}',
      'trash.summaryMany': '{count} Trash entries · {size}',
      'trash.restoreAll': 'Restore all',
      'trash.deleteAll': 'Delete all permanently',
      'trash.refresh': 'Refresh',
      'trash.emptyTitle': 'Trash is empty',
      'trash.emptyHint': 'Deleted sessions will appear here.',
      'trash.retry': 'Try again',
      'entry.archived': 'Archived',
      'entry.pinned': 'Pinned',
      'entry.sessionMany': '{count} sessions',
      'entry.deletedAt': 'Deleted {time}',
      'entry.restore': 'Restore',
      'entry.restoring': 'Restoring…',
      'entry.delete': 'Delete permanently',
      'entry.restoreLabel': 'Restore “{title}”',
      'entry.deleteLabel': 'Delete “{title}” permanently',
      'confirm.cancel': 'Cancel',
      'confirm.close': 'Close',
      'confirm.deleteTitle': 'Delete session?',
      'confirm.deleteActiveDesc': '“{title}” still has work in progress. Deleting it will stop that work and move the session to Trash.',
      'confirm.stopAndDelete': 'Stop and delete',
      'confirm.permTitle': 'Delete permanently?',
      'confirm.permDesc': '“{title}” will be permanently deleted from Trash. This can’t be undone.',
      'confirm.permManyDesc': '“{title}” contains {count} sessions. They will all be permanently deleted. This can’t be undone.',
      'confirm.permConfirm': 'Delete permanently',
      'confirm.emptyTitle': 'Delete all permanently?',
      'confirm.emptyOneDesc': 'This Trash entry and all of its sessions will be permanently deleted. This can’t be undone.',
      'confirm.emptyDesc': 'All {count} Trash entries and their sessions will be permanently deleted. This can’t be undone.',
      'confirm.emptyConfirm': 'Delete all permanently',
      'confirm.deleteBusy': 'Deleting…',
      'confirm.permBusy': 'Deleting…',
      'active.turn': 'A turn is still running',
      'active.subagent': 'Running subagents: {names}',
      'active.subagentPlain': 'Subagents are still running',
      'active.job': 'Running background jobs: {names}',
      'active.jobPlain': 'Background jobs are still running',
      'active.schedule': 'Active scheduled tasks: {names}',
      'active.schedulePlain': 'Scheduled tasks are still active',
      'active.other': '{kind}: {names}',
      'active.otherPlain': 'Unfinished work: {kind}',
      'active.more': '+{count} more',
      'toast.moved': 'Session moved to Trash',
      'toast.movedFamily': 'Session family moved to Trash ({count} sessions)',
      'toast.movedWarnings': 'Session moved to Trash, but some cleanup did not finish',
      'toast.movedFamilyWarnings': 'Session family moved to Trash ({count} sessions), but some cleanup did not finish',
      'toast.restore': 'Restore',
      'toast.restoreFailed': 'Could not restore the session',
      'toast.restoredWithWarnings': 'Session restored, but some workspace state couldn’t be restored',
      'toast.emptyRemoved': 'Session removed',
      'toast.emptyRemovedWarnings': 'Session removed, but some cleanup did not finish',
      'notice.restoredOne': 'Restored 1 Trash entry.',
      'notice.restoredMany': 'Restored {count} Trash entries.',
      'notice.restoredPartial': 'Restored {restored} Trash entries. {failed} could not be restored.',
      'notice.restoredWithWarningsOne': 'Restored 1 Trash entry, but some workspace state couldn’t be restored.',
      'notice.restoredWithWarningsMany': 'Restored {count} Trash entries, but some workspace state couldn’t be restored.',
      'notice.restoredPartialWarnings': 'Restored {restored} Trash entries. {failed} could not be restored, and some workspace state couldn’t be restored.',
      'notice.deleted': 'Deleted permanently.',
      'notice.emptiedOne': 'Deleted 1 Trash entry permanently.',
      'notice.emptiedMany': 'Deleted {count} Trash entries permanently.',
      'notice.emptiedPartial': 'Deleted {deleted} Trash entries. {failed} could not be deleted.',
      'error.sessionNotFound': 'This session no longer exists.',
      'error.entryNotFound': 'This Trash entry no longer exists.',
      'error.sessionActive': 'This session still has work in progress.',
      'error.sessionBusy': 'The session is still stopping. Try again in a moment.',
      'error.unsupportedBackend': 'Deleting and restoring sessions needs the local JSONL session store.',
      'error.unsupportedRuntime': 'This DSH version changed how live sessions are closed. Only saved sessions can be deleted right now.',
      'error.notOwner': 'Only the owner of this DSH instance can manage Trash.',
      'error.invalidRequest': 'The request was not valid.',
      'error.unsafeSessionPath': 'The session files are stored somewhere Trash cannot safely move.',
      'error.restoreConflict': 'A session or folder with this ID already exists. Nothing was restored.',
      'error.restoreIncomplete': 'The files for this Trash entry are incomplete. Nothing was restored.',
      'error.network': 'Could not reach DSH. Check that it is still running.',
      'error.storageError': 'The session store could not be read or written. Nothing was changed.',
      'error.deleteFailed': 'The session could not be moved to Trash.',
      'error.deleteAfterStop': 'The delete did not finish, and live session state may have changed. Refresh to see what remains.',
      'error.restoreFailed': 'The session could not be restored.',
      'error.purgeFailed': 'The Trash entry could not be deleted.',
      'error.failed': 'The operation failed.',
      'error.withMessage': 'The operation failed: {message}',
    }

    const ZH = {
      'delete.label': '删除会话',
      'delete.tooltip': '移入回收站',
      'delete.aria': '删除会话“{title}”',
      'untitled': '未命名会话',
      'trash.title': '回收站',
      'trash.intro': '删除的会话会保留在这里，直到你恢复或彻底删除它们。恢复后会话会回到原工作区，并保留原来的归档和置顶状态。',
      'trash.loading': '正在读取回收站…',
      'trash.working': '正在处理…',
      'trash.summaryOne': '1 个回收站条目 · {size}',
      'trash.summaryMany': '{count} 个回收站条目 · {size}',
      'trash.restoreAll': '全部恢复',
      'trash.deleteAll': '全部彻底删除',
      'trash.refresh': '刷新',
      'trash.emptyTitle': '回收站是空的',
      'trash.emptyHint': '删除的会话会出现在这里。',
      'trash.retry': '重试',
      'entry.archived': '已归档',
      'entry.pinned': '已置顶',
      'entry.sessionMany': '{count} 个会话',
      'entry.deletedAt': '删除于 {time}',
      'entry.restore': '恢复',
      'entry.restoring': '正在恢复…',
      'entry.delete': '彻底删除',
      'entry.restoreLabel': '恢复“{title}”',
      'entry.deleteLabel': '彻底删除“{title}”',
      'confirm.cancel': '取消',
      'confirm.close': '关闭',
      'confirm.deleteTitle': '删除会话？',
      'confirm.deleteActiveDesc': '“{title}”仍有未结束的工作。删除会停止这些工作，并把会话移入回收站。',
      'confirm.stopAndDelete': '停止并删除',
      'confirm.permTitle': '彻底删除？',
      'confirm.permDesc': '“{title}”将从回收站中彻底删除，无法撤销。',
      'confirm.permManyDesc': '“{title}”包含 {count} 个会话，它们都会被彻底删除，无法撤销。',
      'confirm.permConfirm': '彻底删除',
      'confirm.emptyTitle': '全部彻底删除？',
      'confirm.emptyOneDesc': '这个回收站条目及其所有会话都将被彻底删除，无法撤销。',
      'confirm.emptyDesc': '回收站里的 {count} 个条目及其所有会话都将被彻底删除，无法撤销。',
      'confirm.emptyConfirm': '全部彻底删除',
      'confirm.deleteBusy': '正在删除…',
      'confirm.permBusy': '正在删除…',
      'active.turn': '仍有回合在运行',
      'active.subagent': '运行中的子代理：{names}',
      'active.subagentPlain': '仍有子代理在运行',
      'active.job': '运行中的后台任务：{names}',
      'active.jobPlain': '仍有后台任务在运行',
      'active.schedule': '生效中的定时任务：{names}',
      'active.schedulePlain': '仍有定时任务在生效',
      'active.other': '{kind}：{names}',
      'active.otherPlain': '未结束的工作：{kind}',
      'active.more': '另有 {count} 项',
      'toast.moved': '会话已移入回收站',
      'toast.movedFamily': '会话及其关联会话已移入回收站（共 {count} 个会话）',
      'toast.movedWarnings': '会话已移入回收站，但部分清理未完成',
      'toast.movedFamilyWarnings': '会话及其关联会话已移入回收站（共 {count} 个会话），但部分清理未完成',
      'toast.restore': '恢复',
      'toast.restoreFailed': '无法恢复该会话',
      'toast.restoredWithWarnings': '会话已恢复，但部分工作区状态未能恢复',
      'toast.emptyRemoved': '会话已移除',
      'toast.emptyRemovedWarnings': '会话已移除，但部分清理未完成',
      'notice.restoredOne': '已恢复 1 个回收站条目。',
      'notice.restoredMany': '已恢复 {count} 个回收站条目。',
      'notice.restoredPartial': '已恢复 {restored} 个回收站条目，另有 {failed} 个无法恢复。',
      'notice.restoredWithWarningsOne': '已恢复 1 个回收站条目，但部分工作区状态未能恢复。',
      'notice.restoredWithWarningsMany': '已恢复 {count} 个回收站条目，但部分工作区状态未能恢复。',
      'notice.restoredPartialWarnings': '已恢复 {restored} 个回收站条目，另有 {failed} 个无法恢复，且部分工作区状态未能恢复。',
      'notice.deleted': '已彻底删除。',
      'notice.emptiedOne': '已彻底删除 1 个回收站条目。',
      'notice.emptiedMany': '已彻底删除 {count} 个回收站条目。',
      'notice.emptiedPartial': '已彻底删除 {deleted} 个回收站条目，另有 {failed} 个无法删除。',
      'error.sessionNotFound': '这个会话已不存在。',
      'error.entryNotFound': '这个回收站条目已不存在。',
      'error.sessionActive': '这个会话仍有未结束的工作。',
      'error.sessionBusy': '会话仍在停止中，请稍后再试。',
      'error.unsupportedBackend': '删除和恢复会话需要本机 JSONL 会话存储。',
      'error.unsupportedRuntime': '当前 DSH 版本改变了活动会话的关闭方式，目前只能删除已保存的会话。',
      'error.notOwner': '只有这台 DSH 的所有者才能管理回收站。',
      'error.invalidRequest': '请求无效。',
      'error.unsafeSessionPath': '会话文件所在位置不安全，回收站无法移动。',
      'error.restoreConflict': '已存在相同 ID 的会话或目录，未恢复任何内容。',
      'error.restoreIncomplete': '这个回收站条目的文件不完整，未恢复任何内容。',
      'error.network': '无法连接 DSH，请确认它仍在运行。',
      'error.storageError': '无法读取或写入会话存储，未做任何修改。',
      'error.deleteFailed': '无法把会话移入回收站。',
      'error.deleteAfterStop': '删除未完成，活动会话状态可能已改变。请刷新查看当前结果。',
      'error.restoreFailed': '无法恢复该会话。',
      'error.purgeFailed': '无法删除该回收站条目。',
      'error.failed': '操作失败。',
      'error.withMessage': '操作失败：{message}',
    }

    // -----------------------------------------------------------------------
    // Styles (theme tokens only; no literal colors)
    // -----------------------------------------------------------------------
    const ROW_CSS = `
.dst-rowButton{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin:-4px;border:none;border-radius:var(--dsw-radius-xs);padding:0;background:transparent;cursor:pointer;color:var(--dsw-alias-label-tertiary)}
.dst-rowButton>svg{width:14px;height:14px}
.dst-rowButton:focus-visible{outline-offset:-2px}
.dst-rowButton:disabled{cursor:default;opacity:.5}
@media (hover:hover){.dst-rowButton:hover{color:var(--dsw-alias-label-primary)}}
`

    const PAGE_CSS = `
.dst-root{display:flex;flex-direction:column;width:100%;max-width:720px;min-width:0;color:var(--dsw-alias-label-primary)}
.dst-settings{gap:24px}
.dst-header{display:flex;flex-direction:column;gap:6px}
.dst-body{display:flex;flex-direction:column;gap:12px;min-width:0}
.dst-title{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dst-intro{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-tertiary)}
.dst-progress{height:2px;overflow:hidden;border-radius:999px;background:var(--dsw-alias-interactive-bg-hover)}
.dst-progressBar{width:38%;height:100%;border-radius:inherit;background:var(--dsw-alias-state-business-primary);animation:dst-progress 1.2s ease-in-out infinite}
@keyframes dst-progress{0%{transform:translateX(-110%)}100%{transform:translateX(370%)}}
.dst-toolbar{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.dst-summary{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dst-toolbarActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dst-list{display:flex;flex-direction:column;gap:8px;min-width:0}
.dst-entry{display:flex;align-items:center;gap:12px;min-width:0;padding:12px 16px;border:0.5px solid var(--dsw-alias-settings-card-stroke);border-radius:var(--dsw-radius-xl);background:var(--dsw-alias-settings-card-fill)}
.dst-entryText{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.dst-entryTitleRow{display:flex;align-items:center;gap:6px;min-width:0}
.dst-entryTitle{margin:0;min-width:0;overflow:hidden;font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-primary);text-overflow:ellipsis;white-space:nowrap}
.dst-entryMeta{margin:0;min-width:0;overflow:hidden;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);text-overflow:ellipsis;white-space:nowrap}
.dst-entryActions{display:flex;align-items:center;gap:8px;flex:none}
.dst-badges{display:inline-flex;align-items:center;gap:4px;flex:none}
.dst-badge{display:inline-flex;align-items:center;height:16px;padding:0 5px;border-radius:var(--dsw-radius-sm);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:11px;line-height:16px;white-space:nowrap}
.dst-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:160px;padding:24px 16px;border:0.5px dashed var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-xl);color:var(--dsw-alias-label-tertiary)}
.dst-emptyIcon{display:inline-flex;margin-bottom:4px;color:var(--dsw-alias-label-tertiary)}
.dst-emptyTitle{margin:0;font-size:14px;line-height:22px;font-weight:500;color:var(--dsw-alias-label-secondary)}
.dst-emptyHint{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary)}
.dst-loading{margin:0;padding:24px 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dst-error{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.dst-errorBox{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px;border-radius:var(--dsw-radius-md);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 10%,transparent)}
.dst-notice{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.dst-noticeError{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.dst-noticeWarning{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-state-warn-primary);overflow-wrap:anywhere}
.dst-srOnly{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.dst-button{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md);background:transparent;color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px;cursor:pointer;white-space:nowrap}
.dst-button:disabled{cursor:not-allowed;opacity:.4}
.dst-buttonSm{height:28px;padding:0 10px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px}
.dst-buttonOutline{box-shadow:inset 0 0 0 var(--dsh-hairline-width,.5px) var(--dsh-button-outline-color,var(--dsw-alias-border-l3))}
.dst-buttonGhost{color:var(--dsw-alias-label-secondary)}
.dst-buttonDanger{color:var(--dsw-alias-state-error-primary)}
@media (hover:hover){
  .dst-buttonOutline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dst-buttonGhost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
  .dst-buttonDanger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger,var(--dsw-alias-interactive-bg-hover))}
}
.dst-button:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.dst-modalLayer{position:fixed;inset:0;z-index:2000;display:flex;align-items:center;justify-content:center;box-sizing:border-box;padding:max(24px,var(--dsh-frame-overlay-top,24px)) 24px;pointer-events:auto}
.dst-modalMask{position:absolute;inset:var(--dsh-frame-chrome-top,0px) 0 0;backdrop-filter:var(--dsw-mask-blur)}
.dst-modalMask::after{content:'';position:absolute;inset:0;background:var(--dsw-alias-bg-mask-1);animation:dst-modal-enter var(--ds-transition-duration) var(--ds-ease-in-out)}
.dst-modal{position:relative;z-index:1;box-sizing:border-box;display:flex;flex-direction:column;gap:20px;width:min(380px,100%);max-height:100%;padding:0 0 24px;overflow:hidden;border-radius:var(--dsw-radius-panel);background:var(--dsw-alias-bg-layer-2);box-shadow:var(--dsw-elevation-prominent);animation:dst-modal-enter var(--ds-transition-duration) var(--ds-ease-in-out)}
@keyframes dst-modal-enter{from{opacity:0}to{opacity:1}}
.dst-modal:focus{outline:none}
.dst-modalScroll{display:flex;flex-direction:column;min-height:0;overflow:auto}
.dst-modalHeader{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:22px 24px 12px}
.dst-modalTitle{margin:0;font-size:16px;line-height:24px;font-weight:500;color:var(--dsw-alias-label-primary)}
.dst-modalClose{flex:none;display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:none;border-radius:var(--dsw-radius-sm);background:transparent;color:var(--dsw-alias-label-secondary);cursor:pointer}
.dst-modalClose:disabled{cursor:not-allowed;opacity:.4}
@media (hover:hover){.dst-modalClose:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}}
.dst-modalClose:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:-2px}
.dst-modalDesc{margin:0;padding:0 24px;font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.dst-modalBody{display:flex;flex-direction:column;gap:10px;min-width:0;padding:0 24px}
.dst-details{margin:0;padding:0 0 0 18px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}
.dst-details li{margin:0}
.dst-modalFooter{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding:0 24px}
.dst-cardError{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
@media (max-width:600px){
  .dst-entry{flex-direction:column;align-items:stretch}
  .dst-entryActions{flex-wrap:wrap}
  .dst-modalFooter{flex-wrap:wrap}
}
@media (prefers-reduced-motion:reduce){
  .dst-modal,.dst-modalMask::after,.dst-progressBar{animation:none}
  .dst-progressBar{width:100%;transform:none}
}
`

    // -----------------------------------------------------------------------
    // Shared small stores: confirmation requests and Trash-revision signal
    // -----------------------------------------------------------------------
    let confirmation = null
    let confirmationKey = 0
    const confirmationListeners = new Set()
    function subscribeConfirmation(listener) {
      confirmationListeners.add(listener)
      return () => { confirmationListeners.delete(listener) }
    }
    function getConfirmation() {
      return confirmation
    }
    function emitConfirmation() {
      for (const listener of [...confirmationListeners]) listener()
    }
    function openConfirmation(request) {
      confirmation = { ...request, key: ++confirmationKey }
      emitConfirmation()
    }
    function closeConfirmation(key) {
      if (confirmation === null) return
      if (key !== undefined && confirmation.key !== key) return
      confirmation = null
      emitConfirmation()
    }

    let trashRevision = 0
    const trashListeners = new Set()
    function subscribeTrashRevision(listener) {
      trashListeners.add(listener)
      return () => { trashListeners.delete(listener) }
    }
    function getTrashRevision() {
      return trashRevision
    }
    function bumpTrash() {
      trashRevision += 1
      for (const listener of [...trashListeners]) listener()
    }

    // -----------------------------------------------------------------------
    // Network and formatting helpers
    // -----------------------------------------------------------------------
    async function requestJson(path, init) {
      let response
      try {
        response = await fetch(`${ROUTE}${path}`, {
          credentials: 'same-origin',
          cache: 'no-store',
          ...init,
        })
      } catch (error) {
        const failure = new Error(error instanceof Error ? error.message : String(error))
        failure.code = 'network'
        throw failure
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        payload = null
      }
      if (!response.ok || payload === null || payload.ok !== true) {
        const failure = new Error(
          typeof payload?.message === 'string' && payload.message !== ''
            ? payload.message
            : `HTTP ${response.status}`,
        )
        failure.code = typeof payload?.code === 'string'
          ? payload.code
          : (response.status === 401 || response.status === 403 ? 'not-owner' : 'request-failed')
        failure.status = response.status
        if (Array.isArray(payload?.active)) failure.active = payload.active
        throw failure
      }
      return payload
    }

    function postJson(path, body) {
      return requestJson(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
    }

    const ERROR_KEYS = {
      'session-not-found': 'error.sessionNotFound',
      'entry-not-found': 'error.entryNotFound',
      'session-active': 'error.sessionActive',
      'session-busy': 'error.sessionBusy',
      'unsupported-backend': 'error.unsupportedBackend',
      'unsupported-runtime': 'error.unsupportedRuntime',
      'not-owner': 'error.notOwner',
      'invalid-request': 'error.invalidRequest',
      'payload-too-large': 'error.invalidRequest',
      'invalid-json': 'error.invalidRequest',
      'unsafe-session-path': 'error.unsafeSessionPath',
      'restore-conflict': 'error.restoreConflict',
      'restore-incomplete': 'error.restoreIncomplete',
      'network': 'error.network',
      'storage-error': 'error.storageError',
      'delete-failed': 'error.deleteFailed',
      'delete-after-stop': 'error.deleteAfterStop',
      'restore-failed': 'error.restoreFailed',
      'purge-failed': 'error.purgeFailed',
      'activity-check-failed': 'error.storageError',
    }

    function errorText(error, t) {
      const code = error !== null && typeof error === 'object' ? error.code : undefined
      const key = typeof code === 'string' ? ERROR_KEYS[code] : undefined
      if (key !== undefined) return t(key)
      if (code === 'request-failed') return t('error.failed')
      const message = error instanceof Error && error.message !== '' ? error.message : ''
      if (message !== '' && code !== 'internal-error') return t('error.withMessage', { message })
      if (message !== '') return t('error.failed')
      return t('error.failed')
    }

    function formatBytes(bytes) {
      if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
      const units = ['B', 'KB', 'MB', 'GB']
      let value = bytes
      let unit = 0
      while (value >= 1024 && unit < units.length - 1) {
        value /= 1024
        unit += 1
      }
      return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
    }

    function formatTime(ms, localeId) {
      if (!Number.isFinite(ms) || ms <= 0) return ''
      const date = new Date(ms)
      if (!Number.isFinite(date.getTime())) return ''
      try {
        return date.toLocaleString(localeId || undefined)
      } catch {
        return date.toLocaleString()
      }
    }

    const ACTIVE_LABEL_KEYS = {
      turn: ['active.turn', 'active.turn'],
      subagent: ['active.subagent', 'active.subagentPlain'],
      job: ['active.job', 'active.jobPlain'],
      schedule: ['active.schedule', 'active.schedulePlain'],
    }
    const ACTIVE_MAX_NAMES = 4

    function activityLines(active, t) {
      if (!Array.isArray(active)) return []
      const lines = []
      for (const session of active) {
        const groups = Array.isArray(session?.activity) ? session.activity : []
        for (const group of groups) {
          if (group === null || typeof group !== 'object') continue
          const kind = typeof group.kind === 'string' && group.kind !== '' ? group.kind : 'other'
          const items = Array.isArray(group.items) ? group.items : []
          const names = items
            .map(item => (item !== null && typeof item === 'object'
              ? (typeof item.label === 'string' && item.label !== '' ? item.label : (typeof item.id === 'string' ? item.id : ''))
              : ''))
            .filter(name => name !== '')
          const shown = names.slice(0, ACTIVE_MAX_NAMES)
          let nameText = shown.join(', ')
          if (names.length > ACTIVE_MAX_NAMES) {
            nameText += ` ${t('active.more', { count: names.length - ACTIVE_MAX_NAMES })}`
          }
          if (kind === 'turn') {
            lines.push(t('active.turn'))
            continue
          }
          const known = ACTIVE_LABEL_KEYS[kind]
          if (known !== undefined) {
            lines.push(nameText !== '' ? t(known[0], { names: nameText }) : t(known[1]))
          } else {
            lines.push(nameText !== '' ? t('active.other', { kind, names: nameText }) : t('active.otherPlain', { kind }))
          }
        }
      }
      return [...new Set(lines)].slice(0, 8)
    }

    /** One 16px-line trash glyph, drawn to match the shipped row/action icons. */
    function trashGlyph(size) {
      const px = typeof size === 'number' ? size : 16
      return h('svg', {
        viewBox: '0 0 16 16',
        width: px,
        height: px,
        fill: 'none',
        'aria-hidden': true,
        focusable: 'false',
        shapeRendering: 'geometricPrecision',
      }, [
        h('path', {
          key: 'lid',
          d: 'M2.75 4.25h10.5M6.25 4.25V3a.75.75 0 0 1 .75-.75h2a.75.75 0 0 1 .75.75v1.25M4.25 4.25l.5 8.1a1 1 0 0 0 1 .9h4.5a1 1 0 0 0 1-.9l.5-8.1',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('path', {
          key: 'slots',
          d: 'M6.5 6.75v3.9M9.5 6.75v3.9',
          stroke: 'currentColor',
          strokeWidth: 1.2,
          strokeLinecap: 'round',
        }),
      ])
    }

    // -----------------------------------------------------------------------
    // Client operations shared by all three surfaces
    // -----------------------------------------------------------------------
    async function refreshSessions(ctx) {
      try {
        if (typeof ctx.sessions?.refresh === 'function') await ctx.sessions.refresh()
      } catch (error) {
        console.warn('[dsh-session-trash] could not refresh the session list', error)
      }
    }

    function currentRowSessionId(ctx) {
      try {
        const byId = ctx.sessions?.list?.getSnapshot?.()?.byId ?? {}
        for (const row of Object.values(byId)) {
          if ((row?.retainedBy?.mainView ?? 0) <= 0) continue
          let session = row
          const seen = new Set()
          // A subagent or side conversation keeps the main view while its
          // nearest visible ancestor owns the selected sidebar row.
          while (session !== undefined
            && (session.origin === 'subagent' || session.origin === 'side')
            && typeof session.parentId === 'string'
            && !seen.has(session.id)) {
            seen.add(session.id)
            const parent = byId[session.parentId]
            if (parent === undefined) break
            session = parent
          }
          return session?.id
        }
      } catch {
        return undefined
      }
      return undefined
    }

    function workspaceIdOfSession(ctx, sessionId) {
      try {
        const items = ctx.workspaces?.list?.getSnapshot?.()?.items ?? []
        const workspace = items.find(item => (
          Array.isArray(item?.sessionIds) && item.sessionIds.includes(sessionId)
        ))
        return typeof workspace?.workspaceId === 'string' ? workspace.workspaceId : undefined
      } catch {
        return undefined
      }
    }

    function leaveDeletedSession(ctx, workspaceId) {
      try {
        // A deleted Session must not keep occupying the main view. New Session
        // is the public navigation action that clears the stale main reference.
        // Prefer the deleted Session's workspace when it is still available.
        ctx.uiWorkspace.startSession(workspaceId)
      } catch (error) {
        console.warn('[dsh-session-trash] could not leave the deleted session', error)
      }
    }

    function warningsOf(result) {
      return Array.isArray(result?.warnings) ? result.warnings.length : 0
    }

    function notify(ctx, text, success, action) {
      try {
        ctx.contextMenus.notify(text, success, action)
      } catch (error) {
        console.warn('[dsh-session-trash] could not show a notice', error)
      }
    }

    /**
     * Move a Session to Trash through the Host. The idle path resolves in one
     * call; the active path first throws `session-active`, which the caller
     * turns into a confirmation that re-sends with stopActivity.
     */
    async function performDelete(ctx, t, sessionId, displayTitle, stopActivity) {
      const removesCurrentView = currentRowSessionId(ctx) === sessionId
      const originalWorkspaceId = removesCurrentView ? workspaceIdOfSession(ctx, sessionId) : undefined
      const result = await postJson('/delete', {
        sessionId,
        title: typeof displayTitle === 'string' ? displayTitle : '',
        stopActivity: stopActivity === true,
      })
      bumpTrash()
      await refreshSessions(ctx)
      if (removesCurrentView) leaveDeletedSession(ctx, originalWorkspaceId)
      if (result.trashed === true && typeof result.entryId === 'string') {
        const entryId = result.entryId
        const sessionCount = Array.isArray(result.sessionIds)
          ? result.sessionIds.length
          : 1
        const warnings = warningsOf(result)
        let message
        if (sessionCount > 1 && warnings > 0) {
          message = t('toast.movedFamilyWarnings', { count: sessionCount })
        } else if (sessionCount > 1) {
          message = t('toast.movedFamily', { count: sessionCount })
        } else if (warnings > 0) {
          message = t('toast.movedWarnings')
        } else {
          message = t('toast.moved')
        }
        notify(ctx, message, true, {
          label: t('toast.restore'),
          run: async () => {
            const restored = await postJson('/restore', { id: entryId })
            bumpTrash()
            await refreshSessions(ctx)
            if (warningsOf(restored) > 0) {
              notify(ctx, t('toast.restoredWithWarnings'), false)
            }
          },
          failureLabel: t('toast.restoreFailed'),
        })
      } else {
        const message = warningsOf(result) > 0
          ? t('toast.emptyRemovedWarnings')
          : t('toast.emptyRemoved')
        notify(ctx, message, true)
      }
      return result
    }

    /** Initial row/menu deletion; active sessions open the confirmation dialog. */
    async function beginDelete(ctx, t, sessionId, displayTitle) {
      try {
        await performDelete(ctx, t, sessionId, displayTitle, false)
      } catch (error) {
        await refreshSessions(ctx)
        if (error !== null && typeof error === 'object' && error.code === 'session-active') {
          const title = typeof displayTitle === 'string' && displayTitle.trim() !== ''
            ? displayTitle
            : t('untitled')
          openConfirmation({
            title: t('confirm.deleteTitle'),
            description: t('confirm.deleteActiveDesc', { title }),
            details: activityLines(error.active, t),
            confirmLabel: t('confirm.stopAndDelete'),
            busyLabel: t('confirm.deleteBusy'),
            action: async () => {
              try {
                await performDelete(ctx, t, sessionId, displayTitle, true)
              } catch (actionError) {
                await refreshSessions(ctx)
                throw actionError
              }
            },
          })
        } else {
          notify(ctx, errorText(error, t), false)
        }
      }
    }

    // -----------------------------------------------------------------------
    // Client plugin
    // -----------------------------------------------------------------------
    return {
      inject: ['slots', 'locale', 'contextMenus', 'sessions', 'workspaces', 'uiWorkspace'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        const subscribeLocale = listener => ctx.locale.subscribe(listener)
        const getLocaleSnapshot = () => ctx.locale.getSnapshot()

        ctx.effect(() => ctx.locale.register(NS, 'en', EN), 'dsh-session-trash: English dictionary')
        ctx.effect(() => ctx.locale.register(NS, 'zh', ZH), 'dsh-session-trash: Chinese dictionary')

        /** Repaint a component when the active language changes. */
        function useT() {
          useSyncExternalStore(subscribeLocale, getLocaleSnapshot)
          return t
        }

        function activeLocaleId() {
          try {
            return ctx.locale.getSnapshot().active
          } catch {
            return undefined
          }
        }

        // --- Hover action --------------------------------------------------
        function TrashRowAction({ sessionId, displayTitle }) {
          const translate = useT()
          const [busy, setBusy] = useState(false)
          const title = typeof displayTitle === 'string' && displayTitle.trim() !== ''
            ? displayTitle
            : translate('untitled')
          const onDelete = (event) => {
            event.preventDefault()
            event.stopPropagation()
            if (busy) return
            setBusy(true)
            void beginDelete(ctx, translate, sessionId, displayTitle).finally(() => {
              setBusy(false)
            })
          }
          return h(React.Fragment, null, [
            h('style', { key: 'style' }, ROW_CSS),
            h('button', {
              key: 'button',
              type: 'button',
              className: 'dst-rowButton',
              title: translate('delete.tooltip'),
              'aria-label': translate('delete.aria', { title }),
              disabled: busy,
              onClick: onDelete,
            }, trashGlyph(14)),
          ])
        }

        // --- Menu and nav glyphs ------------------------------------------
        function ContextMenuTrashIcon() {
          return trashGlyph(16)
        }

        function TrashNavIcon({ size }) {
          return trashGlyph(typeof size === 'number' ? size : 16)
        }

        // --- Confirmation dialog ------------------------------------------
        function ConfirmForm({ request }) {
          const translate = useT()
          const [busy, setBusy] = useState(false)
          const [error, setError] = useState(null)
          const busyRef = useRef(false)
          const dialogRef = useRef(null)
          const cancelRef = useRef(null)
          busyRef.current = busy

          // Initial focus and focus restoration. Destructive dialogs open with
          // focus on Cancel so one stray Enter cannot confirm them.
          useEffect(() => {
            const previous = document.activeElement
            const timer = window.setTimeout(() => cancelRef.current?.focus(), 0)
            return () => {
              window.clearTimeout(timer)
              if (previous instanceof HTMLElement && previous.isConnected) {
                try {
                  previous.focus({ preventScroll: true })
                } catch {
                  previous.focus()
                }
              }
            }
          }, [])

          // Escape and Tab belong to the foreground dialog. Capture phase keeps
          // the Settings modal underneath from closing or stealing Tab.
          useEffect(() => {
            const onKeyDown = (event) => {
              if (event.key !== 'Escape' && event.key !== 'Tab') return
              if (event.ctrlKey || event.altKey || event.metaKey) return
              if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                event.stopImmediatePropagation()
                if (!busyRef.current) closeConfirmation(request.key)
                return
              }
              const dialog = dialogRef.current
              if (dialog === null) return
              event.stopPropagation()
              event.stopImmediatePropagation()
              const items = [...dialog.querySelectorAll(
                'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
              )]
              if (items.length === 0) {
                event.preventDefault()
                dialog.focus({ preventScroll: true })
                return
              }
              const first = items[0]
              const last = items[items.length - 1]
              const active = document.activeElement
              if (active === dialog || !dialog.contains(active)) {
                event.preventDefault()
                ;(event.shiftKey ? last : first).focus({ preventScroll: true })
                return
              }
              if (event.shiftKey && active === first) {
                event.preventDefault()
                last.focus({ preventScroll: true })
              } else if (!event.shiftKey && active === last) {
                event.preventDefault()
                first.focus({ preventScroll: true })
              }
            }
            document.addEventListener('keydown', onKeyDown, true)
            return () => { document.removeEventListener('keydown', onKeyDown, true) }
          }, [request.key])

          const close = useCallback(() => {
            if (busy) return
            closeConfirmation(request.key)
          }, [busy, request.key])

          const confirm = useCallback(() => {
            if (busy) return
            setBusy(true)
            setError(null)
            Promise.resolve()
              .then(() => request.action())
              .then(
                () => {
                  closeConfirmation(request.key)
                },
                (reason) => {
                  setBusy(false)
                  setError(reason)
                },
              )
          }, [busy, request])

          const errorMessage = error === null ? null : errorText(error, translate)
          return h(React.Fragment, null, [
            h('style', { key: 'style' }, PAGE_CSS),
            h('div', { key: 'layer', className: 'dst-modalLayer', role: 'presentation' }, [
              h('div', {
                key: 'mask',
                className: 'dst-modalMask',
                'aria-hidden': true,
                onClick: close,
              }),
              h('div', {
                key: 'dialog',
                ref: dialogRef,
                className: 'dst-modal',
                role: 'dialog',
                'aria-modal': 'true',
                'aria-busy': busy,
                'aria-labelledby': DIALOG_TITLE_ID,
                'aria-describedby': request.description ? DIALOG_DESC_ID : undefined,
                tabIndex: -1,
              }, [
                h('div', { key: 'scroll', className: 'dst-modalScroll' }, [
                  h('div', { key: 'header', className: 'dst-modalHeader' }, [
                    h('h2', { key: 'title', id: DIALOG_TITLE_ID, className: 'dst-modalTitle' }, request.title),
                    h('button', {
                      key: 'close',
                      type: 'button',
                      className: 'dst-modalClose',
                      'aria-label': translate('confirm.close'),
                      disabled: busy,
                      onClick: close,
                    }, closeGlyph()),
                  ]),
                  request.description
                    ? h('p', { key: 'desc', id: DIALOG_DESC_ID, className: 'dst-modalDesc' }, request.description)
                    : null,
                  busy
                    ? h('span', { key: 'busy', className: 'dst-srOnly', role: 'status' }, request.busyLabel)
                    : null,
                  (Array.isArray(request.details) && request.details.length > 0) || errorMessage !== null
                    ? h('div', { key: 'body', className: 'dst-modalBody' }, [
                      Array.isArray(request.details) && request.details.length > 0
                        ? h('ul', { key: 'details', className: 'dst-details' }, request.details.map((line, index) => h('li', { key: index }, line)))
                        : null,
                      errorMessage === null
                        ? null
                        : h('p', { key: 'error', className: 'dst-cardError', role: 'alert' }, errorMessage),
                    ])
                    : null,
                ]),
                h('div', { key: 'footer', className: 'dst-modalFooter' }, [
                  h('button', {
                    key: 'cancel',
                    ref: cancelRef,
                    type: 'button',
                    className: 'dst-button dst-buttonOutline',
                    disabled: busy,
                    onClick: close,
                  }, translate('confirm.cancel')),
                  h('button', {
                    key: 'confirm',
                    type: 'button',
                    className: 'dst-button dst-buttonOutline dst-buttonDanger',
                    disabled: busy,
                    onClick: confirm,
                  }, busy ? request.busyLabel : request.confirmLabel),
                ]),
              ]),
            ]),
          ])
        }

        function closeGlyph() {
          return h('svg', {
            viewBox: '0 0 16 16',
            width: 14,
            height: 14,
            fill: 'none',
            'aria-hidden': true,
            focusable: 'false',
          }, [
            h('path', {
              key: 'close',
              d: 'M3.75 3.75l8.5 8.5M12.25 3.75l-8.5 8.5',
              stroke: 'currentColor',
              strokeWidth: 1.4,
              strokeLinecap: 'round',
            }),
          ])
        }

        function ConfirmationHost(props) {
          const request = useSyncExternalStore(subscribeConfirmation, getConfirmation)
          const Portal = props.useDocumentPortal()
          if (request === null) return null
          return h(Portal, null, h(ConfirmForm, { key: request.key, request }))
        }

        // --- Settings Trash page ------------------------------------------
        function TrashSettings() {
          const translate = useT()
          const revision = useSyncExternalStore(subscribeTrashRevision, getTrashRevision)
          const [reloadKey, setReloadKey] = useState(0)
          const [state, setState] = useState(null)
          const [loading, setLoading] = useState(true)
          const [loadError, setLoadError] = useState(null)
          const [action, setAction] = useState(null)
          const [notice, setNotice] = useState(null)

          useEffect(() => {
            let alive = true
            setLoading(true)
            setLoadError(null)
            requestJson('/state', { method: 'GET' }).then(
              (payload) => {
                if (!alive) return
                setState({
                  items: Array.isArray(payload.items) ? payload.items : [],
                  totalBytes: Number.isFinite(payload.totalBytes) ? payload.totalBytes : 0,
                })
              },
              (error) => {
                if (alive) setLoadError(error)
              },
            ).finally(() => {
              if (alive) setLoading(false)
            })
            return () => { alive = false }
          }, [revision, reloadKey])

          const setSuccess = (key, params) => {
            setNotice({ kind: 'success', key, ...(params === undefined ? {} : { params }) })
          }
          const setFailure = (error) => {
            setNotice({ kind: 'error', error })
          }
          const setWarning = (key, params) => {
            setNotice({ kind: 'warning', key, ...(params === undefined ? {} : { params }) })
          }

          const restoreOne = async (id) => {
            if (action !== null) return
            setAction(`restore:${id}`)
            setNotice(null)
            try {
              const restored = await postJson('/restore', { id })
              bumpTrash()
              await refreshSessions(ctx)
              if (warningsOf(restored) > 0) setWarning('notice.restoredWithWarningsOne')
              else setSuccess('notice.restoredOne')
            } catch (error) {
              setFailure(error)
            } finally {
              setAction(null)
            }
          }

          const restoreAll = async (items) => {
            if (action !== null || items.length === 0) return
            setAction('restore-all')
            setNotice(null)
            try {
              const result = await postJson('/restore-all', {})
              const restored = Number.isFinite(result.restored) ? result.restored : 0
              const failures = Array.isArray(result.failures) ? result.failures : []
              const warnings = warningsOf(result)
              if (restored > 0) {
                await refreshSessions(ctx)
                bumpTrash()
              } else {
                bumpTrash()
              }
              if (failures.length === 0) {
                if (restored === 0) return
                if (warnings > 0) {
                  setWarning(
                    restored === 1 ? 'notice.restoredWithWarningsOne' : 'notice.restoredWithWarningsMany',
                    { count: restored },
                  )
                } else {
                  setSuccess(restored === 1 ? 'notice.restoredOne' : 'notice.restoredMany', { count: restored })
                }
              } else if (restored > 0) {
                setWarning(
                  warnings > 0 ? 'notice.restoredPartialWarnings' : 'notice.restoredPartial',
                  { restored, failed: failures.length },
                )
              } else {
                setFailure({
                  code: typeof failures[0]?.code === 'string' ? failures[0].code : 'restore-failed',
                  message: failures[0]?.message,
                })
              }
            } catch (error) {
              setFailure(error)
            } finally {
              setAction(null)
            }
          }

          const confirmPurge = (item) => {
            const title = item.title || translate('untitled')
            const description = Number(item.sessionCount) > 1
              ? translate('confirm.permManyDesc', { title, count: item.sessionCount })
              : translate('confirm.permDesc', { title })
            openConfirmation({
              title: translate('confirm.permTitle'),
              description,
              confirmLabel: translate('confirm.permConfirm'),
              busyLabel: translate('confirm.permBusy'),
              action: async () => {
                await postJson('/purge', { id: item.id })
                bumpTrash()
                setSuccess('notice.deleted')
              },
            })
          }

          const confirmEmpty = (items) => {
            if (items.length === 0) return
            openConfirmation({
              title: translate('confirm.emptyTitle'),
              description: items.length === 1
                ? translate('confirm.emptyOneDesc')
                : translate('confirm.emptyDesc', { count: items.length }),
              confirmLabel: translate('confirm.emptyConfirm'),
              busyLabel: translate('confirm.permBusy'),
              action: async () => {
                const result = await postJson('/empty', {})
                const deleted = Number.isFinite(result.deleted) ? result.deleted : 0
                const failures = Array.isArray(result.failures) ? result.failures : []
                bumpTrash()
                if (failures.length === 0) {
                  if (deleted === 0) return
                  setSuccess(deleted === 1 ? 'notice.emptiedOne' : 'notice.emptiedMany', { count: deleted })
                  return
                }
                if (deleted > 0) {
                  setWarning('notice.emptiedPartial', { deleted, failed: failures.length })
                  return
                }
                const failure = new Error(
                  typeof failures[0]?.message === 'string' ? failures[0].message : translate('error.purgeFailed'),
                )
                failure.code = typeof failures[0]?.code === 'string' ? failures[0].code : 'purge-failed'
                throw failure
              },
            })
          }

          const busy = action !== null || loading
          const working = action !== null || (loading && state !== null)
          const items = state === null ? [] : state.items
          const totalBytes = state === null ? 0 : state.totalBytes
          const localeId = activeLocaleId()

          const children = []
          if (state === null && loading) {
            children.push(h('p', { key: 'loading', className: 'dst-loading', role: 'status' }, translate('trash.loading')))
          }
          if (state === null && !loading && loadError !== null) {
            children.push(h('div', { key: 'load-error', className: 'dst-errorBox', role: 'alert' }, [
              h('p', { key: 'text', className: 'dst-error' }, errorText(loadError, translate)),
              h('button', {
                key: 'retry',
                type: 'button',
                className: 'dst-button dst-buttonOutline dst-buttonSm',
                onClick: () => { setReloadKey(key => key + 1) },
              }, translate('trash.retry')),
            ]))
          }

          if (state !== null) {
            if (loadError !== null) {
              children.push(h('div', { key: 'refresh-error', className: 'dst-errorBox', role: 'alert' }, [
                h('p', { key: 'text', className: 'dst-error' }, errorText(loadError, translate)),
                h('button', {
                  key: 'retry',
                  type: 'button',
                  className: 'dst-button dst-buttonOutline dst-buttonSm',
                  disabled: loading,
                  onClick: () => { setReloadKey(key => key + 1) },
                }, translate('trash.retry')),
              ]))
            }
            if (notice !== null) {
              const noticeText = notice.kind === 'error'
                ? errorText(notice.error, translate)
                : translate(notice.key, notice.params)
              children.push(h('p', {
                key: 'notice',
                className: notice.kind === 'error'
                  ? 'dst-noticeError'
                  : notice.kind === 'warning' ? 'dst-noticeWarning' : 'dst-notice',
                role: notice.kind === 'error' ? 'alert' : 'status',
              }, noticeText))
            }
            if (items.length === 0) {
              children.push(h('div', { key: 'empty', className: 'dst-empty' }, [
                h('span', { key: 'icon', className: 'dst-emptyIcon', 'aria-hidden': true }, trashGlyph(24)),
                h('p', { key: 'title', className: 'dst-emptyTitle' }, translate('trash.emptyTitle')),
                h('p', { key: 'hint', className: 'dst-emptyHint' }, translate('trash.emptyHint')),
              ]))
            } else {
              children.push(h('div', { key: 'toolbar', className: 'dst-toolbar' }, [
                h('p', { key: 'summary', className: 'dst-summary' },
                  translate(items.length === 1 ? 'trash.summaryOne' : 'trash.summaryMany', {
                    count: items.length,
                    size: formatBytes(totalBytes),
                  })),
                h('div', { key: 'actions', className: 'dst-toolbarActions' }, [
                  h('button', {
                    key: 'refresh',
                    type: 'button',
                    className: 'dst-button dst-buttonGhost dst-buttonSm',
                    disabled: busy,
                    onClick: () => { setReloadKey(key => key + 1) },
                  }, translate('trash.refresh')),
                  h('button', {
                    key: 'restore-all',
                    type: 'button',
                    className: 'dst-button dst-buttonOutline dst-buttonSm',
                    disabled: busy,
                    onClick: () => { void restoreAll(items) },
                  }, action === 'restore-all' ? translate('entry.restoring') : translate('trash.restoreAll')),
                  h('button', {
                    key: 'delete-all',
                    type: 'button',
                    className: 'dst-button dst-buttonOutline dst-buttonSm dst-buttonDanger',
                    disabled: busy,
                    onClick: () => confirmEmpty(items),
                  }, translate('trash.deleteAll')),
                ]),
              ]))

              children.push(h('div', { key: 'list', className: 'dst-list' }, items.map((item) => {
                const title = item.title || translate('untitled')
                const restoring = action === `restore:${item.id}`
                const meta = []
                if (typeof item.cwd === 'string' && item.cwd !== '') meta.push(item.cwd)
                const deletedTime = formatTime(item.deletedAt, localeId)
                if (deletedTime !== '') meta.push(translate('entry.deletedAt', { time: deletedTime }))
                meta.push(formatBytes(item.sizeBytes))
                const badges = []
                if (item.archived === true) badges.push(h('span', { key: 'archived', className: 'dst-badge' }, translate('entry.archived')))
                if (item.pinned === true) badges.push(h('span', { key: 'pinned', className: 'dst-badge' }, translate('entry.pinned')))
                if (Number(item.sessionCount) > 1) {
                  badges.push(h('span', { key: 'sessions', className: 'dst-badge' },
                    translate('entry.sessionMany', { count: item.sessionCount })))
                }
                return h('section', { key: item.id, className: 'dst-entry', 'aria-label': title }, [
                  h('div', { key: 'text', className: 'dst-entryText' }, [
                    h('div', { key: 'title-row', className: 'dst-entryTitleRow' }, [
                      h('h3', { key: 'title', className: 'dst-entryTitle', title }, title),
                      badges.length > 0 ? h('span', { key: 'badges', className: 'dst-badges' }, badges) : null,
                    ]),
                    h('p', { key: 'meta', className: 'dst-entryMeta', title: meta.join(' · ') }, meta.join(' · ')),
                  ]),
                  h('div', { key: 'actions', className: 'dst-entryActions' }, [
                    h('button', {
                      key: 'restore',
                      type: 'button',
                      className: 'dst-button dst-buttonOutline dst-buttonSm',
                      disabled: busy,
                      'aria-label': translate('entry.restoreLabel', { title }),
                      onClick: () => { void restoreOne(item.id) },
                    }, restoring ? translate('entry.restoring') : translate('entry.restore')),
                    h('button', {
                      key: 'delete',
                      type: 'button',
                      className: 'dst-button dst-buttonOutline dst-buttonSm dst-buttonDanger',
                      disabled: busy,
                      'aria-label': translate('entry.deleteLabel', { title }),
                      onClick: () => confirmPurge(item),
                    }, translate('entry.delete')),
                  ]),
                ])
              })))
            }
          }

          return h(React.Fragment, null, [
            h('style', { key: 'style' }, PAGE_CSS),
            h('div', {
              key: 'root',
              className: 'dst-root dst-settings',
              role: 'region',
              'aria-label': translate('trash.title'),
              'aria-busy': loading || action !== null,
            }, [
              h('div', { key: 'header', className: 'dst-header' }, [
                h('h2', { key: 'title', className: 'dst-title' }, translate('trash.title')),
                h('p', { key: 'intro', className: 'dst-intro' }, translate('trash.intro')),
              ]),
              h('div', { key: 'body', className: 'dst-body' }, [
                working
                  ? h('div', {
                    key: 'progress',
                    className: 'dst-progress',
                    role: 'progressbar',
                    'aria-label': translate('trash.working'),
                  }, h('div', { className: 'dst-progressBar' }))
                  : null,
                ...children,
              ]),
            ]),
          ])
        }

        // --- Slot registrations -------------------------------------------
        ctx.slots.inject('sidebar.workspaces.session.row.action', () => ctx.slots.register({
          name: 'sidebar.workspaces.session.row.action',
          id: 'session-trash.delete',
          order: 300,
          label: () => t('delete.label'),
        }, TrashRowAction))

        ctx.effect(() => ctx.contextMenus.register({
          id: 'session-trash.delete',
          target: 'session',
          order: 700,
          observe: () => [ctx.locale],
          resolve: target => [{
            id: 'delete',
            label: t('delete.label'),
            icon: { key: ICON_KEY },
            danger: true,
            separatorBefore: true,
            afterContent: true,
            run: () => beginDelete(ctx, t, target.sessionId, target.displayTitle),
          }],
        }), 'dsh-session-trash: session menu action')

        ctx.slots.inject('contextMenu.icon', () => ctx.slots.register({
          name: 'contextMenu.icon',
          key: ICON_KEY,
        }, ContextMenuTrashIcon))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'session-trash',
          order: 30,
          label: () => t('trash.title'),
        }, TrashSettings))

        ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
          name: 'settings.section.icon',
          id: 'session-trash',
          order: 30,
          label: () => t('trash.title'),
        }, TrashNavIcon))

        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'session-trash.confirm',
          order: 100,
        }, ConfirmationHost))
      },
    }
  },
})
