; 亿阅 NSIS 安装器 / 卸载器自定义脚本（electron-builder 的 nsis.include）
;
; electron-builder 生成的卸载器已经会处理：
;   - 结束仍在运行的亿阅进程（卸载前检查）
;   - 删除安装目录、桌面快捷方式、开始菜单快捷方式、AppUserModelId
;   - 删除控制面板「应用和功能」里的卸载项与安装信息注册键
;   - 取消文件关联（删除 ProgID 键与 OpenWithProgids 里的条目）
; 这里补充两件它没做的事：
;   1. 卸载时询问是否一并清除本机书架 / 进度 / 设置 / 听书缓存
;      （数据在 %APPDATA%\yiyue-reader；导出的 TXT 在「下载\亿阅」，属于用户文档，不动）。
;      静默卸载（Uninstall 亿阅.exe /S）不弹窗、默认保留数据；
;      需要连同数据一起静默清理时：Uninstall 亿阅.exe /S --delete-app-data
;   2. 恢复被文件关联改写过的扩展名默认描述（.txt/.epub/.md/.docx/.rtf 的 HKCU\Software\Classes
;      默认值被写成了「文本文件」等说明文字；卸载器删了 ProgID，却没还原这个默认值）。

!macro yiyueRestoreExt EXT DESC
  ReadRegStr $R0 HKCU "Software\Classes\${EXT}" ""
  StrCmp $R0 "${DESC}" 0 +2
    DeleteRegValue HKCU "Software\Classes\${EXT}" ""
!macroend

!macro customUnInstall
  IfSilent +3
  MessageBox MB_YESNO|MB_ICONQUESTION "是否同时删除亿阅的本地书架、阅读进度、设置和听书缓存？$\r$\n$\r$\n「是」：一并清除（不可恢复）$\r$\n「否」：保留数据，以后重新安装亿阅还能接着看$\r$\n$\r$\n已导出的 TXT 文件（下载\亿阅）不受影响。" IDNO +2
  RMDir /r "$APPDATA\yiyue-reader"

  !insertmacro yiyueRestoreExt ".txt"  "文本文件"
  !insertmacro yiyueRestoreExt ".epub" "EPUB 电子书"
  !insertmacro yiyueRestoreExt ".md"   "Markdown 文档"
  !insertmacro yiyueRestoreExt ".docx" "Word 文档"
  !insertmacro yiyueRestoreExt ".rtf"  "RTF 文档"
!macroend
