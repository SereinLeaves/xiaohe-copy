# 小鹤双拼辅助抄写器

用自己的长文练小鹤双拼。应用只有顺序抄写模式。粘贴小说或导入 UTF-8 TXT，切换到英文输入源，然后按空格开始。

- 新手模式显示两键编码和后两个字。熟练模式在停顿或输错时提示。盲打模式用 Tab 查看编码。
- 可在顶栏开启「空格上屏」，打对完整编码后按空格确认。退格可撤销当前键或退到上一字。
- 击键音效默认开启，可在顶栏关闭。声音由浏览器合成，支持离线使用。
- 原文标点、换行和缩进随正文带出。可纠正多音字、复制已抄文本并查看每日进度。
- 文章和进度保存在当前浏览器。同一浏览器中打开同一路径的离线文件即可续抄。

## 直接使用

从 GitHub Release 下载 `xiaohe-copy-trainer.html`，用 Chrome 打开。无需安装或登录。换电脑后，请把原文重新导入。

## 从源码运行

需要 Node.js 22.18 或更高版本。

```sh
npm ci
npm run dev
npm test
npm run typecheck
npm run build
npm run build:offline
```

离线文件为 `dist-offline/xiaohe-copy-trainer.html`。应用在本地处理文本。系统中文输入法候选词与五笔方案暂未支持。

## 许可证

源自 [shuangpin-practice](https://github.com/z1803406304/shuangpin-practice)，保留上游 [MIT 许可证](LICENSE)。这是独立的第三方练习工具，与小鹤输入法权利人无关联。项目携带 [Vue](licenses/vue.txt)、[pinyin-pro](licenses/pinyin-pro.txt) 和 [Vite](licenses/vite.txt) 的许可声明。离线构建把这些声明内嵌到 HTML。英文输入训练所需的小鹤键位映射保留在源码中。
