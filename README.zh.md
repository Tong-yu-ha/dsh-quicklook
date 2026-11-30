<p align="center"><img src="assets/icon-1024.png" width="240" alt="dsh-quicklook"></p>

# dsh-quicklook

**你在看什么，直接让我看。**

按下 `Ctrl+Shift+Q`，当前窗口连同它的标题、进程名和文件路径一起进对话——不用截图、不用存文件、不用拖拽。DSH 窗口自动跳到前面，你直接问就行。

> 为 DeepSeek Harness 写的 Windows 插件。普通权限运行，不弹 UAC。

---

![同一个动作，从 5 步变成 2 步](assets/demo-compare.png)

## 它解决什么

想给 AI 看屏幕的时候，现在的流程是：

```
Win+Shift+S → 拖选区域 → 切回 DSH → Ctrl+V → 打字
```

五步，还得中断思路。

装了它之后：

```
Ctrl+Shift+Q → 打字
```

**两步。**

## 它比截图多给的东西

按下热键时，插件不只截一张图，还顺手把上下文一起带上：

```
[截图]
窗口：SolidWorks - 支架装配体.SLDASM
进程：SLDWORKS.exe  pid 12345
路径：D:\设计\支架装配体.SLDASM
---
帮我看看这个界面有什么问题
```

所以 AI 看到的不是「一张图」，而是「你在改哪个文件的哪个界面」。这是截图工具给不了的。

## 安装

```sh
dsh plugin --profile <你的 profile> add github:yudhe/dsh-quicklook
```

或者从 Release 下载预构建包：

```sh
dsh plugin --profile <你的 profile> add https://github.com/yudhe/dsh-quicklook/releases/download/v0.1.0/dsh-quicklook-0.1.0.tgz
```

装完重启 DSH，插件会自动拉起一个后台小进程（helper）监听热键。

## 使用

1. 在任意软件里（SolidWorks、设置页、报错框、浏览器）
2. 按 `Ctrl+Shift+Q`
3. DSH 跳到前台，对话里出现截图 + 窗口信息 + 一句预设问题
4. 直接回车，或者改成你想问的

## 配置

默认值写在 `lib/index.js` 的 `DEFAULTS`，也可以在看板的插件配置里覆盖：

| 键 | 默认 | 说明 |
|---|---|---|
| `hotkey` | `Ctrl+Shift+Q` | 全局热键，支持 `Ctrl/Alt/Shift/Win + 字母/数字/F1-F12` |
| `presetQuestion` | 自动 | 不写＝按窗口场景自动挑一句（GitHub、报错、文档、终端各有各的问法，每张不重样）；写成一段固定文字＝每张都用这句；用 `竖线` 分隔多句＝每次随机挑；写成空字符串＝只发图不发问句。可用占位符 `{title}` `{process}` |
| `includeProcess` | `true` | 是否带上进程名、pid、路径 |
| `activateWindow` | `true` | 发完消息是否把 DSH 拉到前台 |
| `pollMs` | `800` | 检查新截图的时间间隔 |

## 隐私

- 只在**你按下热键的那一刻**截一张图，不做任何持续录屏
- 截图只写到本机 `%LOCALAPPDATA%\dsh-quicklook\shots\`，随下一张覆盖
- 图片走 DSH 自己的附件通道，发给模型的部分和你手动上传一张图片完全一样
- 没有任何网络上报、没有账号、没有远程服务

## 工作原理

```
你按热键
  └─ helper.exe（PowerShell 常驻，普通权限）
       ├─ RegisterHotKey 捕获全局热键
       ├─ GetForegroundWindow 取当前窗口
       ├─ CopyFromScreen 截屏 → 压到长边 1600 / JPEG 80
       └─ 写 shot.jpg + shot.json
  └─ 插件 host 侧
       ├─ 发现新截图 → ctx.attachments.admitPromptContent()
       ├─ session.append('user/message', ..., { surfaceOp: 'append' })
       └─ Activate DSH window
```

为什么必须有个 helper？因为热键要在 **DSH 不在前台**时也能响应，而 DSH 自己的进程收不到后台键盘事件。

## 已知限制

- **仅 Windows**（依赖 Win32 `RegisterHotKey` / `CopyFromScreen`）
- **DRM 保护的视频**（Netflix 等）截出来是黑屏，系统级防护
- **锁屏界面 / UAC 弹窗**截不到，Windows 安全桌面隔离
- 某些 GPU 渲染窗口可能截到黑屏（用的是前台区域拷贝，多数情况正常）
- 快捷键被别的软件占用时，插件会注册失败并在日志里说明

日志：`%LOCALAPPDATA%\dsh-quicklook\helper.log` 和 `plugin.log`

## License

MIT