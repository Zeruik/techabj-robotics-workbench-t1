# Ubuntu 传感器接入助手

在安装工作台的 Ubuntu 22.04 主机上打开终端。以普通用户执行，安装阶段会请求 sudo。主机要有可用的 Ubuntu 软件源（含 universe）、正确的时钟和网络。先检查板厂系统更新要求，在开发镜像上验证，勿在运行中的设备上升级依赖。

```bash
vekiro-ros doctor
vekiro-ros setup
vekiro-ros configure
vekiro-ros start
```

- doctor 读取系统、设备树型号、ROS 目录、串口、相机、I²C、SPI、CAN 和依赖情况。设备节点存在不代表传感器在正常工作。
- setup 选择 Jammy/Humble 或 Noble/Jazzy。缺少 ROS 源时下载固定版本的 [ros2-apt-source](https://github.com/ros-infrastructure/ros-apt-source/releases/tag/1.3.0)，校验 SHA-256，再用 apt 安装 ROS Base、rosbag2、OpenCV、串口库和模型发布工具。默认先确认，可用 --yes 自动化。不会安装桌面 RViz 或改写 shell 配置。移除工作台不会删除共享的 ROS 软件和用户配置。
- configure 按编号选择串口，输入视频地址和主机接收地址，回车保留原值。优先选择 /dev/serial/by-id 下的稳定名称。串口权限不足时检查设备所属组。不要用 sudo 启动接收器。
- start 自动加载系统 ROS 2，默认接收 127.0.0.1:9750。另开终端执行 `vekiro-ros watch` 查看话题和类型，`vekiro-ros record` 在当前目录记录 /t1 下的消息和配置中的额外话题。Ctrl+C 停止。视频占用空间较大，录制前检查磁盘。录制可能含人像和环境信息，别把数据包和配置上传仓库。
- 没有硬件可单独执行 `vekiro-ros demo`，只在 /t1_demo 下发布模拟 IMU，和真实采集分开。仅需本机通信时，各终端先设置 `export ROS_LOCALHOST_ONLY=1`。

## 设备调试台

在应用菜单打开 Vekiro 维刻设备调试台或运行 `vekiro-debug`，无需启动 ROS。先确认板卡手册中的端口用途。打开串口可能改变 DTR/RTS 并复位某些板子。调试前断开执行器动力，使用测试总线。每次发送都要勾选许可并确认目标和内容。界面只保留近期记录，不自动写盘。

| 入口 | 使用方法 |
|---|---|
| 检查 4G | 使用 ModemManager 的 mmcli 读取状态、注册和信号，按按钮刷新。缺组件时可执行 `sudo apt install modemmanager`，注意服务可能探测串口。联网和 APN 由系统网络设置管理。 |
| GPS / NMEA | 选择模块的 NMEA 输出口，设置波特率并连接。需模块已启用 GGA。默认隐藏经纬度，勾选显示位置可本地查看。不要误选 AT、诊断或数据口。 |
| RS-485 / UART | 使用自动收发方向的 USB 转 485 适配器。设置波特率和校验位，按字节显示 HEX。输入不带 CRC 的 Modbus RTU 帧可自动追加低字节在前的 CRC16。接收块不代表完整协议帧。 |
| SocketCAN | 通过板厂驱动和系统工具预先启用 can0 等接口并确认速率。经典 CAN 数据帧支持标准或扩展 ID，发送 1 至 8 字节。无 CAN FD、自动重发任务或厂商电机解码。应用禁发不等同于控制器硬件静默。 |

**将 GPS 送入 ROS 2**：先断开调试台的 GPS 连接，再运行 `vekiro-ros configure`，分别选择 ESP32 串口和 GPS 串口并设置 GPS 波特率。运行 `vekiro-ros start` 后订阅 `/t1/gps/fix`（sensor_msgs/NavSatFix，传感器 QoS）。仅接收校验有效的 GGA，使用主机接收时间，椭球高按海拔加大地水准面差计算，缺少数据时为 NaN。无定位时状态为 NO_FIX。停止输出时应检查时间戳。未校准 GPS 天线与机体之间的变换。

位置隐藏仅适用于 GPS 预览。通用串口显示原始字节，ROS 话题和录制包会包含真实位置。仅本机使用时在各终端设置 `export ROS_LOCALHOST_ONLY=1`。不要公开上传含轨迹的录制文件。

## 接线与数据约定

推荐 RK3588 或 x86-64 PC 做接收主机。其他运行相同 Ubuntu arm64 的树莓派、Jetson、RK356x 可检查环境后试用。板厂内核、UART 引脚、摄像头驱动和硬件加速需单独适配。ESP32 和 K230 作为数据源。这里没有 ESP 固件、控制输出或 ROS 1 桥。

每帧为一个 UTF-8 JSON 对象。串口默认 115200，每行一帧；UDP 每包一帧，最多 4096 字节。左右串口顺序不限，按 id 区分。不要让两台设备发送相同 id。背部九轴接任意一路，或第三路单独传。左侧用 left_thigh 和 left_shin，右侧用 right_thigh 和 right_shin。示例每行独立发送。

```jsonl
{"id":"back","gyro":[0,0,0],"accel":[0,0,9.81],"mag":[0.000021,0,0]}
{"id":"left_shin","gyro":[0.1,0,0],"accel":[0,0,9.81]}
{"id":"left_knee","torque_nm":3,"current_a":2,"voltage_v":24,"angle_rad":0.2,"absolute_rad":1.1}
{"id":"terrain","label":"stairs"}
```

- gyro、accel、mag 按传感器 XYZ 顺序，单位分别为 rad/s、m/s²、T。坐标系为 imu_位置，默认发布 /t1/imu/位置/data_raw 和可选的 mag。未计算姿态，四个 MPU6050 无需伪造磁场值。连续两秒未收到 IMU 会提示。高频采集优先提高波特率或使用 UDP。
- 电机适配器须先按真实协议解码。每帧提供全部五项，发布到 /t1/motor/编号/字段名，另有 state（JointState）。默认编号 left_knee、right_knee。地形标签发布到 /t1/terrain。没有电机 CAN 指令或力矩闭环。
- K230 输入可用 OpenCV 能解码的 RTSP/HTTP 地址或本地相机编号，输出 /t1/camera/image_raw/compressed。雷达由厂商 ROS 2 驱动发布 /scan，可将点云等话题加到 watch 列表。
- 配置保存在 ~/.config/techabj-t1/sensors.json，支持修改 imus、motors、baud、namespace、watch 等。用 --config 指定另一份文件。只在可信隔离网络接收 UDP 和视频，UDP 无认证。网关在数据进入队列前记录主机接收时间，未做跨设备时钟同步、标定或传感器融合。不可直接用于穿戴控制。
