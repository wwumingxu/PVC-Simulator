# 北科大视觉循迹控制器

视觉搜索、基础中线及位置式转向 PID 来自北京科技大学雁过留痕队的 [BiliLBD/USTB_Swan 固定提交](https://github.com/BiliLBD/USTB_Swan/tree/a7719e643c5a7d207ba0f3e41ccc433411461d2a)。本目录内的 `controller.c`、`figure8.h` 和 `scan_lane.h` 为本仿真编写的宿主适配、环岛及十字处理。车端工程、赛事报告和生成的控制器 ZIP 均不随本仓库分发。

## Windows 完整包

解压 Windows x64 完整包后，双击「启动视觉仿真.cmd」即可使用随包的预编译控制器。视觉循迹和编辑器自由预览共用该组件。来源为北京科技大学「雁过留痕」团队的 [BiliLBD/USTB_Swan](https://github.com/BiliLBD/USTB_Swan)，由作者授权本项目随 Windows 完整包分发编译版。

## 从源代码首次准备

启用北科大方案时，服务可自动从上游固定提交读取所需文件。在自己的电脑上也可以提前准备。在 `gatecar-simulator` 目录执行：

```sh
python ustb_package.py
```

准备工具只读取校验清单中的 9 个文件，逐一检查 SHA-256，再在本机提取赛道搜索、边线计算、摄像头标定表和转向控制的必要部分。生成的是纯循迹源码包，无打靶模块或硬件驱动。首次在线准备需要访问 `raw.githubusercontent.com`，仿真运行还需要 GCC 或 Clang 编译器。

## 离线准备

从上游取得上述提交的完整源码目录，保留原有目录结构。在 `gatecar-simulator` 中运行：

```sh
python ustb_package.py --source "/path/to/USTB_Swan"
```

也可以通过环境变量 `GATECAR_USTB_SOURCE` 指定该目录。脚本输出控制器缓存路径。默认位置为仓库旁的工作区数据目录 `GateCar数据/controllers/ustb/`（与 `gatecar-simulator` 同级）。准备成功后无需再次联网，适配器代码或 SDK 内容更新后将生成对应版本的缓存。指定 `--source` 会重新核验本地文件。

上游团队源码的权利归原作者。本项目的 MIT 许可证适用于原创适配部分。拟另行分发团队源码时，请联系[上游作者](https://github.com/BiliLBD/USTB_Swan#联系方式)确认授权。
