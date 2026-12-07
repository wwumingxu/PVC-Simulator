# 项目来源与版权

本项目由 wwumingxu 在 qq735 的电磁门仿真项目 GateCar Simulator 上继续开发。原作提供车辆仿真、场景、相机和控制器接口，本仓库在此基础上开发了 PVC 纯视觉仿真、北科大循线适配以及可交互的赛道拼装台。[GateCar Simulator](https://github.com/qq735/gatecar-simulator) · [原版来源声明](https://github.com/qq735/gatecar-simulator/blob/529b5838c090be5f1e2f42dffe08c4943353f14d/NOTICE.md)

| 组件 | 来源与许可 |
| --- | --- |
| GateCar 仿真基础 | Copyright (c) 2026 GateCar Simulator contributors。已保留 MIT 许可及原版权声明。[上游许可证](https://github.com/qq735/gatecar-simulator/blob/529b5838c090be5f1e2f42dffe08c4943353f14d/LICENSE) |
| PVC 视觉仿真扩展、赛道编辑器及本仓库原创适配代码 | Copyright (c) 2026 wwumingxu and PVC-Simulator contributors，MIT。[本仓库许可证](LICENSE) |
| 北科大循线方法 | 来源为北京科技大学第 21 届「雁过留痕」团队，项目由 BiliLBD 公开。Windows 完整版经作者授权随附已编译的视觉循线控制器。该组件保留原作者权利，本仓库的 MIT 授权适用于本仓库原创部分。[BiliLBD/USTB_Swan](https://github.com/BiliLBD/USTB_Swan) · [所用上游版本](https://github.com/BiliLBD/USTB_Swan/tree/a7719e643c5a7d207ba0f3e41ccc433411461d2a) |
| Windows 便携运行环境 | 包含 CPython、NumPy、SciPy 和 Shapely。随附的原始许可、版权说明和第三方组件清单位于发行包的 `runtime/python/LICENSE.txt`、`runtime/python/COMPONENTS.txt` 和各包的 `.dist-info/licenses/` 目录。 |
| Three.js 和附属模块 | 包括 OrbitControls、GLTFLoader、BufferGeometryUtils。保留 three.js authors 的 MIT 声明。[Three.js 许可证](gatecar-simulator/web/vendor/LICENSE_three.txt) |
| V11 车模 | 来自 GateCar 上游随项目发布的 61 实例装配快照，用于外观与布局展示。几何外观为布局参考，车辆动力学参数另行计算。[上游模型说明](https://github.com/qq735/gatecar-simulator/blob/529b5838c090be5f1e2f42dffe08c4943353f14d/NOTICE.md) |

本项目的训练赛道和仿真结果用于视觉调试。转载本项目时欢迎同时附上 [PVC-Simulator 项目地址](https://github.com/wwumingxu/PVC-Simulator)。复制或分发本软件的全部或实质性部分时，请按 MIT 许可保留版权和许可声明。
