# MEMORY

## design-canvas 初始视口缩到 10%、内容不可读

- 现象：多个 DCSection 纵向堆叠且画板很高（手机 844 / 桌面 800）时，首屏自动 fit 落在 minScale 10%，标题被裁、内容偏小。
- 根因：starter/design-canvas.jsx 的初始 fit 是 contain 适配，且分区标题/画板标签按屏幕尺寸反向缩放（常数项 Q 很大）；世界越高、分区越多，解出的 scale 越小。
- 修复：把画板组织成 2 个横向长分区（一行手机、一行桌面+附板），压缩世界高度；便签 DCPostIt 用 top≥150 避开分区副标题；窄画板（390px）标签控制在 6 字内防低缩放截断。