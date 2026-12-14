# TECHABJ Robotics Workbench T1

**T1 · 第一代本地机器人模型可视化、关节配置和安全范围扫描工具。** Version `1.1.0`.

TECHABJ Robotics Workbench 默认载入宇树 Go2 官方机器人描述，也可以打开其他 URDF 模型及网格文件。在浏览器中查看三维模型、拖动关节预览姿态、自动扫描关节范围和末端 XYZ/RPY 包络、编辑原始 XML，并导出模型和当前关节姿态 JSON。导入的模型文件在本机浏览器中读取，项目不会上传用户导入的模型内容。作者：TechABJ（Bilibili：理工阿白菌）。

## 快速开始（Windows）

需要 Python 3.10+ 与 Node.js 22.12+（推荐 22 LTS）。首次运行：

```powershell
npm ci
python run.py start
```

浏览器会打开 `http://127.0.0.1:5173/`。之后用以下命令管理服务：

```powershell
python run.py status
python run.py stop
```

也可以双击 `启动.bat` 或 `关闭.bat`。首次使用仍需先执行一次 `npm install`。

## 使用方法

1. 打开一个 `.urdf`，或选文件夹一次导入描述与网格。打开工程/保存工程会读写 `.urdfw` 压缩工程，其中包含 URDF、网格与配置状态；单独导出 `.urdf` 时网格仍需一并交付。资源必须是工程相对路径，歧义文件名和外部 URL 会被拒绝。导入后自动检测并扫描，顶部状态显示“未配置、已配置、自动配置中、已自动配置”。停止分析会取消扫描并恢复该次扫描开始前的关节姿态。
2. **没有 URDF 时**可导入 STL 文件组装静态零件集合。默认 STL 单位为 mm，可切换 m。每个网格会成为一个零件，初始按固定关节连接；工具无法仅从网格可靠推断真实铰链与运动顺序。选中零件后用右侧父零件、关节类型和三轴原点编辑器逐步定义装配；应用前会校验 URDF 树。
3. 在左侧结构树或三维视口选择 Link。右侧可以隐藏/显示、重命名 URDF Link、恢复导入时的名称、调节透明度并恢复默认。选中 Link 后可直接扫描关联关节。选择 Joint 后可拖动限位滑块或机器人预览姿态；红绿蓝三轴操控器提供关节安装原点平移和 Roll/Pitch/Yaw 旋转。URDF 单个 revolute Joint 仍只有一条运动轴，多轴运动由多个关节组合。
4. 关节限制面板提供可选的速度上限（rad/s）和最大 effort（转动关节通常是 N·m，移动关节通常是 N）。勾选并填值后写入 URDF；关闭勾选或留空会移除对应限制。它们是 URDF 元数据，不会把网页变成带执行器动力学的物理仿真器。
5. 自动扫描得到各关节的连续安全区以及选定末端的六维空间包络。安全区基于当前其余关节姿态逐关节扫描。一键配置使用每关节 32 个区间样本和 128 个六维姿态样本；手动“扫描全部安全范围”和“扫描末端 XYZ + 姿态”分别使用 120 与 1024 个样本，计算更慢、采样更密。自动配置只写入包含当前载入姿态的候选限位区，边界向内缩一个采样间距；这些离散限位不是多关节同时运动的安全证明。末端 Link 可在扫描栏显式选择，包含树形机构的分支。
6. 展开“总质量分配”，输入 kg 总质量，勾选要参与分配的封闭视觉网格 Link，然后点击“按体积分配质量”。质量按每个 Link 的封闭三角网格体积比例分配并写入 URDF；既有惯量张量按质量比例缩放，新建惯量使用包围盒估算。请在工程使用前复核密度与估算假设。
7. 配置历史支持最多 80 个撤销 / 重做快照，覆盖关节姿态、轴与安装原点、连接、限位、零件名称、透明度、可见状态和质量修改。点击时间线步骤可以恢复。使用“URDF 源码”编辑 XML，返回视图仍保留未应用文本。分别导出 URDF 文件与 `robot-pose.json`；URDF 本身不保存关节当前角度。
8. 自动配置后先在右侧查看“自动配置结果确认”，检查 URDF 结构、候选限位数和模型提示，再确认继续。选择纯单目、双目深度或 RGB-D，并可增加超声/声呐、LiDAR、PyTorch 与强化学习方向；ROS、Gazebo 版本可填写或留空要求后续核对兼容性。点击“生成实施指南和提示词”后可复制 ROS/Gazebo/PyTorch 提示词或下载中英文 Markdown 指南。传感器选择是集成计划，不会凭空添加传感器硬件、外参或插件；生成器也不会安装依赖、运行仿真或训练模型。

窗口宽度低于 850 px 时，结构、三维视图和检查器会纵向排列，页面可上下滚动；扫描与主题/语言等操作仍保留，不再因窄屏被隐藏。

自碰撞使用缓存的 BVH 查三角面相交，并对适用的封闭网格补充实体包含检查。相邻链和固定刚性组件按装配关系排除。移动操作对每个中间姿态采样（旋转约 1°、平移约 2 mm），但不构成数学上的连续运动碰撞证明。质量体积工具拒绝开口、非流形及方向不一致网格；封闭检查也不证明网格没有自交。浮动和平面关节不纳入自动扫描；连续关节扫描 -π 到 +π，但不自动改写其连续语义。

## 验证和开发

```powershell
npm ci
npm run test:unit
python -m unittest discover -s tests -p 'test_*.py'
npx playwright install chromium
npm test
npm run build
npm audit --audit-level=high
npm run audit:release -- --stage
```

最后一条生成 `.release/` 下的独立发布候选包和 SHA-256 清单。发布应以该候选包为唯一来源。GitHub Actions 运行单元、界面、Python 生命周期、构建、依赖与发布候选检查。启动器默认只监听 `127.0.0.1`，`python run.py start --port 5200` 可指定空闲端口；运行日志保存在被忽略的 `.runtime/` 目录。

## 开源基础

3D 场景和 URDF 解析基于 [Three.js](https://github.com/mrdoob/three.js)（MIT）、[urdf-loader](https://github.com/gkjohnson/urdf-loaders)（Apache-2.0）及 [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh)（MIT）。本项目没有复制其源码；依赖由 npm 安装。`urdf-loader` 的 Apache-2.0 条款与 NASA/JPL 署名限制见上游仓库。

项目日志见 [CHANGELOG.md](CHANGELOG.md)。

版权所有 © 2026 TechABJ · 理工阿白菌。项目代码采用 MIT License；各机器人模型保留其上游许可。
