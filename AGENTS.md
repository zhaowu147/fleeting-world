# FLEETING WORLD 秀场

本机协作目录为 `/Users/asagiri/Desktop/fleeting-world`，预览地址为 `http://127.0.0.1:4192/`。目录里的静态页面可用 `python3 -m http.server 4192 --bind 127.0.0.1` 运行。Codex 和 Antigravity/Gemini 使用同一份源码。`时世逝/fleeting-world` 是早期视觉原型，4191 是用户明确排除的端口。

## 实拍与节奏

- 以用户提供的 `Woman_walking_on_runway_e0e152e9_4K.mp4` 为第一套。八套走台原片在 `catalog/videos/`，与 `catalog/garments/` 的商品图同名。
- 首页样板八款的成片、封面和备用图集都已经戴上同一张象牙白全脸面具。买家替换视频时使用自己的成片造型。
- 每套取人物全身连贯画面，保留原生的脸、头颈和衣领。对齐左右承重脚、脸的位置和全身尺度。与原片同步查看抬脚方向、肩线、下巴及鞋底，再使用新素材。
- `assets/runway/film/` 下的 `walk.mp4` 与 `look-02.mp4` 至 `look-08.mp4` 都有 52 帧，左半幅为 RGB，右半幅为透明遮罩。运行 `python tools/pack-runway.py --ffmpeg /path/to/ffmpeg` 可生成网页所用的桌面、手机与备用素材。八套共享一条时间轴，每 0.90 秒走完左右两步，第 0、26 帧交替落脚。页面、浏览器回退模式及预览视频均按这一速度播放。

## 换装与悬浮商品

- 空气中五件单品沿一圈半的纵深轨道运动，在右前景停靠。正向滚动时新衣从左侧横过模特。反向时现穿衣服按原路退出。越过身体中心的那一帧隐藏光柱、地面光斑并同步切换穿搭。自动模式每七步沿同一轨道向前换一款；手动操作优先，暂停自动换装时模特继续向前走。
- 模特头顶与标题分开，衣领经过身体时落在下巴以下。校验正反滚动、跨多套、首尾环回及触屏。复核每张悬浮商品图的领型、斜带朝向、裤裙比例与影片相符。第一套商品在 `assets/runway/film/piece.webp`，其余在 `assets/runway/piece-02.webp` 至 `piece-08.webp`。

## 替换模特和商品

`catalog/catalog.toml` 的 `videos` 指向当前模特的整组上身成片，`garments/` 放同名商品图。运行 `uv run --locked build.py --plan` 核对配对，再运行构建。构建后的 `showroom.json` 供渲染端读取。每个系列的所有衣款共享步态时钟。

`artwork/四款双模特验收/` 存放同四款商品的两组本地上身成片。按 README 中的两条命令构建，比较两组的桌面和手机播放效果。
