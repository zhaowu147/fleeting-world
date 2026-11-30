# 第三方组件与素材

## 源码包附带的前端库

`vendor/three.module.js` 和 `vendor/three.core.js` 来自 Three.js，使用 MIT 许可证。源码包与导出的静态站均附带 `vendor/THREE-LICENSE.txt`。项目的品牌、动效、样例图像和样例视频与 Three.js 分开授权。[Three.js r186 许可证](https://github.com/mrdoob/three.js/blob/r186/LICENSE)

## 构建与推理依赖

Python 依赖及版本记录在 `pyproject.toml` 和 `uv.lock`，由 uv 安装。姿态检测模型在首次处理新视频时单独下载，下载后校验 SHA-256。MediaPipe Pose Landmarker Full 的模型卡标示 Apache 2.0。[Pose Landmarker Full 模型卡](https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full)

## 页面字体

样板页面通过 Google Fonts 的样式表请求 Cormorant Garamond 与 Noto Serif SC。可在 `index.html` 与 `styles.css` 中替换或自行托管字体。[Cormorant Garamond](https://fonts.google.com/specimen/Cormorant+Garamond) · [Noto Serif SC](https://fonts.google.com/noto/specimen/Noto+Serif+SC)
