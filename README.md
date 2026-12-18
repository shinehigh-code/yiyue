# 亿阅

本地电子书阅读器。Windows 端基于 Electron，Android 端用 WebView 外壳，两端共用 `app/index.html` 这一份页面。

## 功能

- 导入 `txt` / `md` / `docx` / `epub` / `rtf` / `html` / `csv` / `json` / `log`，txt 自动识别常见中文编码并分章
- 输入目录页或章节网址抓取网页书，只允许公网 http/https，拦截内网与回环地址
- 书架支持按类型自动分类和自定义分类，可调主题、列数、排序、进度显示
- 阅读设置：字号、行距、边距、字体、浅色/深色、背景图与透明度、简繁转换、目录（左侧半屏）、全文搜索、书签、导出 txt
- 听书：Windows 端支持 Edge 在线语音和系统离线语音，断网时自动切换本地语音；Android 端调用系统 TTS，可切换已安装的语音引擎
- 无痕阅读与 6 位数字密码的私密空间（私密空间仅做书架过滤，不是内容加密）
- Windows 端支持单实例、文件关联、窗口状态记忆、媒体键与快捷键

## 目录

```
app/index.html      页面与阅读逻辑（两端共用）
src/                Electron 主进程、preload、听书引擎与离线语音脚本
android/            Android 外壳、桥接代码与构建脚本
tests/              基于 CDP 的端到端测试与测试夹具
tools/              图标生成脚本
build/              图标与 NSIS 安装脚本
```

## 开发与测试

需要 Node.js 18+。

```bash
npm install
npm start          # 启动 Windows 端
npm test           # 端到端测试（tests/e2e.js）
npm run test:pick  # 听书选位面板测试
npm run test:vault # 私密空间测试
```

测试通过 `tests/cdp.js` 启动真实 Electron 窗口，用 CDP 操作页面，不依赖 Playwright。测试截图输出到 `work/`（已忽略）。

## 打包

### Windows

```bash
npm run dist
```

输出到 `dist/`：`Yiyue-<版本>-x64-Setup.exe`、`Yiyue-<版本>-x64-Portable.exe`。安装包未签名，首次运行可能出现 SmartScreen 提示。

### Android

需要 JDK 17、Android SDK 的 `platforms/android-34/android.jar` 和 `build-tools`（34.x）：

```bash
JAVA_HOME=/path/to/jdk17 \
ANDROID_JAR=/path/to/android-34/android.jar \
BUILD_TOOLS=/path/to/build-tools/34.0.0 \
bash android/build.sh
```

输出 `dist/Yiyue-<版本>-Android.apk`。构建时会把 `app/index.html` 复制到 `android/assets/`。首次构建会生成调试签名 `android/debug.keystore`。

## 数据位置

- Windows：`%APPDATA%\yiyue-reader`（书架、进度、设置、听书缓存）
- Android：应用私有目录
- 导出的 txt 保存在系统下载目录的 `亿阅` 文件夹

应用不包含统计或上传逻辑。网页抓取和在线语音需要联网，其余功能离线可用。

## 说明

- 网页书只提取服务器返回的 HTML，不执行页面脚本，需要登录或纯前端渲染的站点抓不到正文。
- EPUB 只提取文字和图片，不还原原书排版。
- 在线语音依赖微软 Edge 语音服务，网络不通时会切到本机离线语音（音色取决于系统语音包）。
- 私密空间只隐藏书架条目，不加密数据文件。

## 第三方

- [Readability.js](https://github.com/mozilla/readability)（Apache-2.0）用于网页正文提取
- [msedge-tts](https://www.npmjs.com/package/msedge-tts)（MIT）用于在线语音合成
- Electron、electron-builder（MIT）

## 许可

MIT
