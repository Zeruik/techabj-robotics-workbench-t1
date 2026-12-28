# Vekiro Studio 3.0 使用指南

## 没有硬件时先试一遍

1. 打开「实验回放」。初始演示是 100 Hz 合成数据，标有「合成数据」。拖动时间轴或点曲线可定位帧，鼠标拖动模型可改变观察角度。
2. 点「定位缺测」，五个 IMU 应变成 4 / 5，左小腿隐藏。进入「数据分析」查看缺测区间、峰值电流及有效积分时长。角度只反映平面倾角估计，不能用作穿戴或电机控制反馈。
3. 「外骨骼」可调大腿长、小腿长、髋宽，再生成模型。力矩数值只含附加末端重量的静态贡献，忽略人体、结构自重及冲击。只有三项尺寸写入模型。
4. 「模型设计 → ROS 2」调整目标系统和话题。在「设备接入」设置波特率、轴向和超时。保存 .urdfw，重新打开后检查。设备路径、凭据、影像与录制不随工程保存，录制请单独导出 MCAP。

## 接入与时钟

| 安装位置 | JSON id | URDF 坐标系 |
| --- | --- | --- |
| 背部九轴 | back | imu_back |
| 左大腿 | left_thigh | imu_left_thigh |
| 左小腿 | left_shin | imu_left_shin |
| 右大腿 | right_thigh | imu_right_thigh |
| 右小腿 | right_shin | imu_right_shin |

默认话题为 /t1/imu/<位置>/data_raw。背部可选 mag，单位 T。左右 ESP32 分别发送对应腿的两种 id。带宽估算依据示例 JSON 字节数和 8N1，不会更改板端参数。Web Serial 需要支持该接口的浏览器和用户逐个授权，最多三个 JSON 串口。RS-485 模式显示接收块，不能假设一块就是一帧。HEX 工具仅计算，不发送。

安装版点「设备接入 → 监听本机 UDP」，仅监听 127.0.0.1:9751。每个数据报一帧 UTF-8 JSON，最多 4096 字节。停止后在内存回看，实时窗口最近 3500 帧，累计 30000 帧自动停止。其他本机进程也能投递数据，避免在不可信的共用机器上采集。

Ubuntu 用户从设备页下载 gateway.json。若已有传感器配置，仅合并 imus、imu_topics 和 baud 字段，保留设备路径。先按 [传感器指南](sensors.md) 安装 ROS 2。以下命令只使用本机通信，在各终端分别设置环境变量。

```bash
export ROS_LOCALHOST_ONLY=1
vekiro-ros demo --studio
# 结束演示后，使用配置好的网关。默认输入端口 9750，与工作台监听端口不同。
vekiro-ros start --config ./gateway.json --studio
# 另开终端录制 ROS 2 MCAP
vekiro-ros record --config ./gateway.json --mcap
```

网关镜像转发 IMU、地形和膝部遥测。视频、雷达和 GPS 可通过 ROS 2 MCAP 或 JSONL 离线回放。每个输入在主机入队前记时，/t1/timing 保存 host_ns、seq 和 t_us。不同 ESP32 的本地计时起点独立，未做硬件同步或漂移校正。先对齐安装轴向，在静态中立姿态设置零点。丢帧与设备重启可能影响估算。

## 文件与隐私

JSONL 每行一帧，ts 为主机毫秒。gyro 单位 rad/s，accel 单位 m/s²。可选 seq 为 32 位无符号序号，t_us 是设备微秒计数。以下为合成数据。

```jsonl
{"id":"back","ts":1000,"seq":1,"t_us":500,"gyro":[0,0,0],"accel":[0,0,9.81]}
{"id":"left_knee","ts":1000,"torque_nm":1,"current_a":2,"voltage_v":24,"angle_rad":0.1,"absolute_rad":1}
{"id":"terrain","ts":1000,"label":"level"}
{"id":"scan","ts":1000,"angle_min":-1,"step":1,"scan":[1,2,3]}
```

camera 使用 jpeg 字段存放 Base64 JPEG，gps 使用 lat、lon 和可选 alt。JSONL 最大 64 MiB，MCAP 最大 192 MiB，最多 30 万样本。支持未压缩与 Zstd MCAP 中的部分 ROS 2 CDR 消息，包括 Imu、CompressedImage（JPEG）、LaserScan、NavSatFix、单膝 JointState 和网关 String。请检查跳过与无效帧计数，保留原文件。导出的 MCAP 使用 Vekiro JSON 通道，不能替代原始 rosbag。CSV 为派生数值。

位置默认隐藏，但原始录制仍含位置或影像。报告仅含通道统计、相对时间、设备设置和派生指标。AI 按钮仅预填报告摘要，发送前请检查服务商、地址与内容。
