<p align="center"><a href="docs/brand.md"><img src="public/brand/vekiro.png" alt="Vekiro Robotics Workbench" width="680"></a></p>

# Vekiro Studio 3.0 · 维刻机器人工作台

**从模型到实验回放**　打开「外骨骼」调节下肢尺寸，生成五个 IMU 坐标系。在「设备接入」查看左右 ESP32 的估算负载，导出网关配置。无需硬件也能点「实验回放 → 定位缺测」，观察左小腿在信号中断时如何隐藏，再到「数据分析」检查序号缺口和电流峰值。[采集与回放指南](docs/studio.md)

Windows x64 和 Ubuntu 22.04 安装版均提供本机只读 UDP 采集、三维回放、JSONL / MCAP 导入和 CSV 报告。ROS 2 网关与独立 CAN 调试台随 Ubuntu 包提供。工作台不下发执行器指令。

打开 URDF 或一组 STL，配置关节和惯量，检查自碰撞，再把模型、网格和当前姿态一起带到 ROS 2。作者为 TechABJ（哔哩哔哩「理工阿白菌」）。

Design a quadruped, inspect URDF models and export a ROS 2 description package locally on Windows or Ubuntu.

**Vekiro 3.0.0** · [Windows 快速启动](#windows-解压即用) · [Ubuntu 22.04](#ubuntu-2204-安装) · [组合干涉排查](docs/agent.md#检查多关节组合干涉)

**界面语言 / Language** · 工作台顶部点 **English** 或 **中文** 即可切换。Linux 设备调试台右上角可单独切换，串口连接保持不变。Select **English** or **中文** in the top bar. The Linux device console has its own language switch. [English preview](docs/workbench-en.png)

[**下载 Windows x64 免安装版**](https://github.com/Zeruik/vekiro/releases/download/v3.0.0/Vekiro-v3.0.0-windows-x64.zip) · [下载 Ubuntu 22.04 版](https://github.com/Zeruik/vekiro/releases/download/v3.0.0/vekiro_3.0.0-1_all.deb) · [Windows SHA-256 校验文件](https://github.com/Zeruik/vekiro/releases/download/v3.0.0/SHA256SUMS.txt) · [所有版本](https://github.com/Zeruik/vekiro/releases) · [浏览器助手与 JSON 配置](docs/agent.md) · [更新日志](CHANGELOG.md)

**第一次运行**　解压 Windows ZIP，双击 `Vekiro.exe`。等待 Go2 自动扫描，展开右侧 **安全范围结果 → 组合干涉**。点击零件名定位，展开样本查看关节读数。每个冲突样本只记录最先检测到的一对。详见[读懂干涉报告](docs/agent.md#检查多关节组合干涉)。

![工作台载入宇树 Go2 并自动扫描关节和四足末端](docs/workbench.png)

## 从 TECHABJ T1 升级

Vekiro 2.0 延续原工作台的 .urdfw 工程格式。旧工程可直接打开。Linux 安装包保留 techabj-t1 包名和原配置目录，旧命令仍可用。Windows 解压到新目录，运行 Vekiro.exe，原来的独立程序可继续保留。

[品牌素材与配色](docs/brand.md) · [传感器接入](docs/sensors.md)

## AI 工程助手 · Windows 和 Ubuntu

打开左侧 **AI · 工程助手**，选择 OpenAI、智谱 GLM、DeepSeek、Claude、Ollama 或自定义接口。工作台识别启动器所在系统、架构和版本，便于按实际环境排查问题。Linux 还会检查 Humble 和 Jazzy 安装目录。

**ROS 2 / AI → AI 助手 → API · 生成配置方案** 可把当前模型参数整理成提示词。先查看发送文本，收到 JSON 后检查差异，确认后才应用。常规离线功能无需密钥。[协议、隐私及接入步骤](docs/agent.md)

## Ubuntu 22.04 安装

**设备调试台** · 安装后从应用菜单打开 Vekiro 维刻设备调试台，或执行 `vekiro-debug`。支持 4G 状态、GPS、RS-485/UART、经典 CAN。[接入与调试说明](docs/sensors.md#设备调试台)

**[五路 IMU、双 ESP32、K230 视频和电机反馈接入教程](docs/sensors.md)** · 安装后运行 `vekiro-ros doctor` 检查环境，`vekiro-ros setup` 安装 ROS 2，`vekiro-ros configure` 选择设备，`vekiro-ros start` 接收数据。

下载 [工作台安装包](https://github.com/Zeruik/vekiro/releases/download/v3.0.0/vekiro_3.0.0-1_all.deb) 和 [Linux 校验文件](https://github.com/Zeruik/vekiro/releases/download/v3.0.0/SHA256SUMS-linux.txt)，在下载目录打开终端，校验通过后安装。

```bash
sha256sum -c SHA256SUMS-linux.txt && sudo apt install ./vekiro_3.0.0-1_all.deb
vekiro
```

也可以在应用菜单搜索 Vekiro。请用普通用户启动，保留终端，使用支持 WebGL 2 的浏览器。若未自动打开，请复制终端中的本机网址。按 Ctrl+C 停止服务。每次启动会分配新端口，请在退出前导出项目，浏览器本地设置可能随端口变化。

- `vekiro --draft` 打开四足尺寸编辑器，`vekiro --lab` 打开机器人实验室。
- `vekiro --no-browser` 只启动本机服务并打印地址。
- 工作台内置网页和示例，运行无需 Node.js 或 ROS。安装依赖可能需要联网。运行导出的 ROS 2 包需要在目标系统单独配置相应的 ROS 2 环境。
- 卸载执行 `sudo apt remove techabj-t1`。已导出的个人文件会保留。
- 在 Ubuntu 22.04 x86-64 上进行自动测试。包中只有 Python 和静态资源，其他架构未验证。源码打包使用 Node.js 22、Python 3 和 dpkg，执行 `npm ci && npm run package:deb`。

## 三维性能与 Draft 四足设计

主视口左下角和 Draft 预览左上角可选「自适应」「清晰」「流畅」。浏览器通过 WebGL 2 请求高性能图形设备，实际显卡由系统选择。自适应依据连续交互帧的间隔逐级调整渲染尺寸。流畅模式将运动时的宽高缩至 62.5%，停下约 0.22 秒后恢复。清晰模式保持原分辨率，设备像素比上限为 2。持续拖动时显示近期绘制帧率和分辨率比例。两处共用本地偏好，不采集硬件标识。此功能没有调用 DLSS、FSR 或生成中间帧，CPU 碰撞扫描速度不受影响。

左侧「Draft · 四足设计」提供 169 组 Cheetah 腿长、两种站姿及静态关节力矩。机身使用简化盒体。电机固定为 12 台 MIT U12，数值基于四脚竖直支撑、无额外负载。载入后可导出 URDF 和独立姿态文件。预计算数据来自 [Draft](https://github.com/davidhnguyen2000/draft) 的 3b03e14 版本，见 [MIT 许可](public/Draft-LICENSE.txt)。如需重建数据，在已以可编辑方式安装该版本的 Python 环境运行 `python scripts/build-draft.py`。日常使用无需安装 Draft。

## Windows 解压即用

1. 下载 `Vekiro-v3.0.0-windows-x64.zip`，在资源管理器中选择“全部解压”。GitHub 自动提供的 Source code 压缩包留给开发者使用。
2. 双击解压目录内的 **Vekiro.exe**。控制窗口会显示本机网址，默认浏览器会打开工作台。首次进入可直接用内置宇树 Go2 试跑。
3. 使用中保留控制窗口。完成后先点 **保存工程** 下载 `.urdfw`，再点 **停止并退出** 或关闭控制窗口。仅关闭浏览器标签页时服务仍在运行。

适用于 64 位 Windows 10 / 11 和支持 WebGL 2 的 Edge、Chrome 等现代浏览器。运行工作台不需要安装 Python、Node.js、Go、ROS、插件或管理员权限。网页、脚本和示例都在 EXE 内，可离线操作。导入模型由本机浏览器处理。默认服务只绑定 `127.0.0.1`，端口 5181 被占用时自动选择空闲端口。若网页未弹出，点击 **打开工作台** 或复制窗口里的完整地址。

本版 EXE 未做代码签名，Windows 可能提示未知发布者。请从本仓库的 Releases 下载，解压前可在下载目录用 PowerShell 算出 SHA-256，与上面的校验文件逐字对照。校验不符请勿运行。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath .\Vekiro-v3.0.0-windows-x64.zip
```

**Windows quick start** — Extract the portable ZIP, double-click `Vekiro.exe` and keep its window open. Click **English** for English. Save your project before closing the launcher. The offline workbench uses the default WebGL 2 browser. ROS 2 is needed only on the system where you build the exported package.

## 从工作台到 ROS 2

新项目可以先点左下角 **ROS 2 · 模板**。下肢外骨骼支持大腿、小腿和髋间距，差速底盘支持轮半径、轮距和车长，多模态支架支持双目基线、相机和雷达高度。模板的质量、速度、力矩与活动范围仅供可视化，不能据此穿戴或驱动设备。尺寸改动后请复核碰撞、坐标和真实机械参数。

在 **ROS 2 / AI** 中选 Ubuntu 22.04 / Humble（默认）或 Ubuntu 24.04 / Jazzy。展开关节余量与传感器话题，核对自动识别的名称和消息类型。连续关节没有位置余量。话题编辑仅保留到模型修订变化，需导出 ZIP 保存。

解压后进入包含 package.xml 的目录。使用 Python 3.10 或更新版本运行 `python3 tools/inspect.py3 check`，无需 ROS。安装对应 ROS 2、colcon 及包依赖后运行 `bash tools/preview.bash`。脚本优先使用当前终端加载的发行版，在临时工作空间编译，退出即清理。无桌面时追加 `rviz:=false`。

传感器调试需在已加载 ROS 环境、能看到驱动话题的终端执行。检查 `config/topics.json` 的 frame、类型和话题，运行 `python3 tools/inspect.py3 watch --seconds 10`，查看接收频率、错误坐标系和时间戳倒退次数。它按本机到达时间统计频率，不能证明设备时钟同步。运行 `python3 tools/inspect.py3 record --output session_01` 开始录制，按 Ctrl+C 停止，再用 `ros2 bag info session_01` 核对。录包可能包含图像及人体运动数据，请仅在获得授权后本地保存。预览不会启动传感器驱动。

### 手动构建示例（Jazzy）

1. 打开包含一个 URDF 和相关资源的目录。自动扫描完成后检查右侧回执、活动范围和警告。也可直接打开示例。
2. 点 **ROS 2 / AI → 自动识别并预览建议**。工作台会识别缺失轴向、视觉几何可补的碰撞体、已知质量可估算的惯量。复制视觉几何可能使复杂模型变慢。缺少行程、额定速度、扭矩或推力时，请按图纸和规格书补齐。默认值仅用于空缺字段。
3. 复核差异后点 **应用改动并重新扫描**。重新打开面板，处理剩余阻塞项。可单独下载 **模型报告 JSON**，也可直接点 **下载 ROS 2 ZIP**。
4. 将 ZIP 解压到 ROS 2 工作空间的 `src` 目录，确保只有一层包目录。例如 `src/go2_description/package.xml`。在已配置 ROS 2 Jazzy、colcon 和 rosdep 的 Ubuntu 24.04 上，从工作空间根目录执行以下命令。自定义模型请替换包名。

```bash
source /opt/ros/jazzy/setup.bash
rosdep install --from-paths src --ignore-src -r -y
colcon build --packages-select go2_description
source install/setup.bash
ros2 launch go2_description display.launch.py
```

![ROS 2 导出面板和 AI 方案预览入口](docs/ros.png)

没有图形桌面时，在最后一条命令末尾加 `rviz:=false`。已有独立的 `/joint_states` 来源时，加 `publish_joints:=false` 避免重复发布。检查 `/robot_description`、`/joint_states`、`/tf` 和 `/tf_static`。RViz 的固定坐标系取模型根 Link。若根 Link 带惯量，启动时额外添加一个无质量固定父坐标系以兼容 [KDL](https://github.com/ros/kdl_parser/blob/jazzy/kdl_parser/src/kdl_parser.cpp)，原文件不变。需要原树时使用 `kdl_root:=false`。具体用法可参阅 [robot_state_publisher](https://github.com/ros/robot_state_publisher/tree/jazzy) 与 [joint_state_publisher](https://github.com/ros/joint_state_publisher/tree/ros2/joint_state_publisher)。

| 导出内容 | 用途 |
| --- | --- |
| `urdf/robot.urdf` 与 `meshes/` | 只收集被模型引用的资源并去重，重写为包内 `package://` 路径。无外部资源时省略 meshes 目录。 |
| `package.xml` 与 `CMakeLists.txt` | ament_cmake 描述包。重新分发前核对模型许可证并替换维护者等占位信息。 |
| `launch/display.launch.py` 与 `rviz/model.rviz` | 启动状态发布器和 RViz 预览，只加载描述模型。 |
| `config/pose.json` 与 `workbench.json` | 保存独立关节初始姿态、模型参数、碰撞诊断、现有采样分析及 ROS 2 预检结果。 |

**范围与限制**　Windows 版负责建模和导出。ROS 2 运行环境需另备。描述包只用于可视化，不启动硬件控制器、驱动、Gazebo 或训练任务。导出移除 Gazebo 插件、transmission 与 ros2_control 扩展，原始工程请单独保留。支持 STL、自包含 DAE、纯几何 OBJ 以及 URDF 中直接引用的 PNG/JPEG。不打包 OBJ 的外部 MTL 和 DAE 外链纹理。请先把 Xacro 展开成 URDF。导出前请检查模型中的注释、名称、网格元数据和共享许可。

## 从 STL 或大模型方案开始

只有 STL 时，先按 mm 或 m 选择单位，再选择文件。工作台创建固定装配。若各零件共用 CAD 坐标，请在关节面板中填入安装原点、类型、父零件和实际上下限，勾选 **保留零位装配位置** 后点 **应用连接**。工作台会换算视觉、碰撞和惯性原点。普通的 **应用原点** 会直接调整安装变换。几何本身无法唯一确定运动链和额定参数。

在 **ROS 2 / AI → AI 助手** 中复制提示词，把经过核实的装配关系、轴心和参数一并提供给助手。粘回 JSON 方案就能检查改动。浏览器代理还可使用 `window.techabj.inspect()`、`draft()`、`preview(plan)`、`configure()` 和 `exportRos2()`。也可通过 API 生成方案，发送前请检查名称、尺寸和参数。详见 [助手接口与双 STL 实例](docs/agent.md)。

## 使用方法

1. 打开一个 `.urdf`，或选文件夹一次导入描述与网格。打开工程/保存工程会读写 `.urdfw` 压缩工程，其中包含 URDF、网格与配置状态。单独导出 `.urdf` 时网格仍需一并交付。资源必须是工程相对路径，歧义文件名和外部 URL 会被拒绝。导入后自动检测并扫描，顶部状态显示“未配置、已配置、自动配置中、已自动配置”。停止分析会取消扫描并恢复该次扫描开始前的关节姿态。
2. **没有 URDF 时**可导入 STL 文件组装静态零件集合。默认 STL 单位为 mm，可切换 m。每个网格会成为一个零件，初始按固定关节连接。工具无法仅从网格可靠推断真实铰链与运动顺序。选中零件后用右侧父零件、关节类型和三轴原点编辑器逐步定义装配。应用前会校验 URDF 树。
3. 在左侧结构树或三维视口选择 Link。右侧可以隐藏/显示、重命名 URDF Link、恢复导入时的名称、调节透明度并恢复默认。选中 Link 后可直接扫描关联关节。选择 Joint 后可拖动限位滑块或机器人预览姿态。红绿蓝三轴操控器提供关节安装原点平移和 Roll/Pitch/Yaw 旋转。URDF 单个 revolute Joint 仍只有一条运动轴，多轴运动由多个关节组合。
4. 关节限制面板提供可选的速度上限（rad/s）和最大 effort（转动关节通常是 N·m，移动关节通常是 N）。勾选并填值后写入 URDF。关闭勾选或留空会移除对应限制。它们是 URDF 元数据，不会把网页变成带执行器动力学的物理仿真器。
5. 自动扫描得到各关节的连续安全区以及选定末端的六维空间包络。安全区基于当前其余关节姿态逐关节扫描。一键配置使用每关节 32 个区间样本和 128 个六维姿态样本。手动“扫描全部安全范围”使用 120 个区间，“扫描末端 XYZ + 姿态”使用 1024 个姿态样本，计算更慢、采样更密。自动配置只写入包含当前载入姿态的候选限位区，只在发现干涉的边缘向内留一个采样间距，不重复收缩无干涉的机械边界。这些离散限位不是多关节同时运动的安全证明。末端 Link 可在扫描栏显式选择，包含树形机构的分支。
6. 展开“总质量分配”，输入 kg 总质量，勾选要参与分配的封闭视觉网格 Link，然后点击“按体积分配质量”。质量按每个 Link 的封闭三角网格体积比例分配并写入 URDF。既有惯量张量按质量比例缩放，新建惯量使用包围盒估算。请在工程使用前复核密度与估算假设。
7. 配置历史支持最多 80 个撤销 / 重做快照，覆盖关节姿态、轴与安装原点、连接、限位、零件名称、透明度、可见状态和质量修改。点击时间线步骤可以恢复。使用“URDF 源码”编辑 XML，返回视图仍保留未应用文本。分别导出 URDF 文件与 `robot-pose.json`。URDF 本身不保存关节当前角度。
8. 自动配置后先在右侧查看“自动配置结果确认”，检查 URDF 结构、候选限位数和模型提示，再确认继续。选择纯单目、双目深度或 RGB-D，并可增加超声/声呐、LiDAR、PyTorch 与强化学习方向。ROS、Gazebo 版本可填写或留空要求后续核对兼容性。点击“生成实施指南和提示词”后可复制 ROS/Gazebo/PyTorch 提示词或下载中英文 Markdown 指南。传感器选择是集成计划，不会凭空添加传感器硬件、外参或插件。生成器也不会安装依赖、运行仿真或训练模型。

窗口宽度低于 850 px 时，结构、三维视图和检查器会纵向排列，页面可上下滚动。扫描与主题/语言等操作仍保留，不再因窄屏被隐藏。

自碰撞使用缓存的 BVH 查三角面相交，并对适用的封闭网格补充实体包含检查。相邻链和固定刚性组件按装配关系排除。移动操作对每个中间姿态采样（旋转约 1°、平移约 2 mm），但不构成数学上的连续运动碰撞证明。质量体积工具拒绝开口、非流形及方向不一致网格。封闭检查也不证明网格没有自交。浮动和平面关节不纳入自动扫描。连续关节扫描 -π 到 +π，但不自动改写其连续语义。


## 源码开发

源码版使用 Node.js 22.12+、npm 和 Python 3.10+。在仓库根目录执行 `npm ci`，然后执行 `python run.py start`。也可使用 `启动.bat` 和 `关闭.bat`。用 `python run.py status` 查询状态，`python run.py stop` 停止。开发服务默认使用 `http://127.0.0.1:5173/`，日志放在被忽略的 `.runtime/` 下。开发服务只扫描当前页面入口，不提供打包目录、测试输出和启动器状态文件。请通过启动器打开网页。

```powershell
npm ci
npm run test:unit
python -m unittest discover -s tests -p 'test_*.py'
npx playwright install --only-shell chromium
npm test
npm run build
npm audit --audit-level=high
npm run audit:release -- --stage
```

### 构建 Windows x64 发布包

发布机另需 Go 1.27.5、MinGW-w64 的 `windres` 和上述 Playwright Chromium。项目使用标准库编译原生控制窗口并嵌入前端生产构建。第三方许可、内部文件清单和 SHA-256 校验文件随构建生成。

```powershell
npm run package:win
npm run test:win
```

产物在 `.release/windows/`。验收从磁盘 ZIP 解压，在只保留系统路径的子进程中启动 EXE，核对服务与资源哈希，离线加载 Go2、扫描并导出，再检查关闭和端口占用。可在带默认浏览器的测试桌面上运行 `python scripts/test-desktop.py <解压后 EXE 路径>` 验证正常启动和退出。源码审计会另建允许发布的目录及清单，不包含本机运行记录。

[GitHub Actions](https://github.com/Zeruik/vekiro/actions/workflows/ci.yml) 验证 Windows 成品和由其导出的 Go2 包。Windows 导出包分别在 Humble 和 Jazzy 测试，Ubuntu 导出包在 Humble 测试。ROS 2 作业使用对应的 ros-base 镜像，运行 colcon、无界面 launch 和虚拟桌面 RViz，核对关节值、动态 TF、静态 TF 与模型描述，并保存可视化截图。该测试不覆盖实机。

## 开源与许可

工作台基于 [Three.js](https://github.com/mrdoob/three.js)、[three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)、[urdf-loader](https://github.com/gkjohnson/urdf-loaders) 和 [fflate](https://github.com/101arrowz/fflate)。内置 [Unitree Go2 模型来源](public/robots/unitree-go2/SOURCE.md) 和 [BSD 3-Clause 许可](public/robots/unitree-go2/LICENSE) 单独保留。NASA/JPL 相关声明见 [urdf-loader 上游](https://github.com/gkjohnson/urdf-loaders) 和发行包 `licenses` 目录。

版权所有 © 2026 TechABJ · 理工阿白菌。项目代码采用 [MIT License](LICENSE)。另见 [隐私与工程边界](SECURITY.md)。
