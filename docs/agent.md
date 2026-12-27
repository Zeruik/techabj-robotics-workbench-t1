# 让浏览器助手配置 URDF

## 直接接入 API

使用 [最新版本](https://github.com/Zeruik/vekiro/releases/latest) 的 Windows EXE 或 Ubuntu 安装包启动。源码开发服务器不包含 API 转发功能。打开左侧 **AI · 工程助手**。服务和模型名是可修改的示例，按账号实际权限填写。

| 服务 | 协议 | 认证 |
|---|---|---|
| OpenAI GPT | [Responses](https://platform.openai.com/docs/api-reference/responses/create) | Bearer |
| 智谱 GLM、DeepSeek | [Chat Completions](https://api-docs.deepseek.com/guides/multi_round_chat/) | Bearer |
| Claude | [Messages](https://platform.claude.com/docs/en/api/messages/create) | x-api-key |
| Ollama | 本机 Chat Completions | 通常留空 |
| 第三方网关 | 任选上述三种协议 | 随协议选择 |

1. 确认完整请求 URL，包括末尾的 /responses、/chat/completions 或 /messages。远程服务需 HTTPS。本机 HTTP 仅支持 127.0.0.1 或 [::1]。不接受 URL 内嵌凭据、查询串或重定向。填写模型 ID，最后填密钥。切换协议、服务或修改地址会清空密钥。
2. 点 **测试连接**，确认后只要求回复 OK。测试和正式请求都可能计费。仅支持单次非流式文本，未接入工具调用或多轮记忆。停止等待不保证服务商终止计费。
3. 输入问题，按需关闭系统摘要。Windows 提供系统名称和程序架构，Linux 提供发行版与架构。均含工作台版本，不读取主机名、用户名、序列号或 GPS。常规问答默认不附带模型。勾选后读取此刻的模型快照，更新模型后请重新打开助手。查看将发送的文本后再确认。
4. 需要调整模型时，在 **ROS 2 / AI → AI 助手 → API · 生成配置方案** 打开带模型上下文的请求，补充实测规格。返回后点 **检查 JSON 并预览**，核对差异后手动应用。不要把模型输出当作设备控制指令。

密钥经过本机启动器转发，关闭助手会清空输入框。应用不保存密钥或问答记录。只使用可信的浏览器、扩展和网关，服务商的数据留存政策可能不同。请求上限 512 KiB，响应上限 2 MiB。401 请核对密钥，404 检查地址和模型，429 检查额度和限流，502 检查网络、本机推理服务和响应格式。

使用 Ollama 时，将模型 ID 换成本机已安装的完整名称。遇到 500 或长时间无响应，先检查推理服务与可用内存。资源紧张可选择较小的模型，缩短上下文，先取消附带模型参数做一次短问答。上下文太短时可能无法容纳完整配置，务必检查输出。

也可使用下面的离线复制、粘贴流程。

## 复制给助手

1. 载入 URDF 或一组 STL，等导入和扫描结束。如果有未应用的 XML 修改，先在源码页应用，或撤回改动。
2. 点击 **ROS 2 / AI**，在表单里填上已经核实的规格。展开 **AI 助手**，点 **复制模型与提示词**。也可只点 **生成当前表单 JSON** 看格式。
3. 把提示词连同图纸中的父子关系、轴心位置、正向、行程和额定参数提供给你信任的助手。提示词包含部件名称、尺寸、质量、惯量、姿态和运动范围，分享前请检查。它不含网格二进制文件。模型名与参数本身也可能是保密信息。
4. 把返回的纯 JSON 粘回文本框，点击 **检查 JSON 并预览**。看到未知字段、版本过期或结构错误时，请先修订方案。检查前后值、估算项和剩余阻塞项，确认后点 **应用改动并重新扫描**。时间线可回到之前的状态。
5. 再次打开 **ROS 2 / AI**。解决所有阻塞项后下载描述包。导出读取已应用的模型，预览中的草稿不会写入文件。

可以在复制的提示词后追加以下要求。

> 先核对我的关节表。原点用新父 Link 的局部坐标，转轴用关节局部坐标。遇到没有证据的额定参数请留空。不要从几何尺寸猜扭矩或推力。只返回符合工作台格式的 JSON，不要代码围栏。

## 通过浏览器自动操作

只在工作台自己的页面上下文中使用 `window.techabj`。下表按 API 版本 1 说明。桌面启动器提供网页资源、系统摘要和按需发起的模型请求。浏览器代理通过当前页面操作工作台，没有远程控制、任意文件读取或系统命令接口。请只给可信的浏览器代理访问权限。能点击页面的代理也能点击确认按钮，页面预览无法替代操作者的授权约束。

| 方法 | 返回值与影响 |
| --- | --- |
| `status()` | 检查 `loaded`、`busy`、`unapplied`、`revision`、`configuration`。导入、计算、导出时请等待。 |
| `inspect()` | 读取当前模型的 JSON 副本。包含拓扑、单位、独立与从动关节、视觉与碰撞几何、局部包围盒、质量惯量、姿态、碰撞诊断、采样结果、ROS 2 预检。 |
| `draft()` | 根据缺失项返回建议补全的方案。仅生成草稿，未给定的硬件参数留空。 |
| `preview(plan)` | 校验并显示差异，返回 `changes`、`ros2.errors`、`ros2.warnings`。原模型保持不变。 |
| `await configure()` | 关闭预览后运行“一键配置 URDF”。有可比较碰撞体时，此操作可能收窄关节限位，可撤销。完成后重新读取状态和报告。 |
| `stop()` | 请求取消运行中的扫描，等待 `busy` 变为 false 后再继续。 |
| `await exportRos2(name)` | 下载已应用模型的 ROS 2 ZIP，返回包名及字节数。可省略包名。 |

以下示例放在已有 Playwright 脚本中运行。`page` 是已打开的工作台页。测试从空白页开始时，可在启动器显示的网址末尾加 `?blank=1`，再通过 `#file-picker` 选择文件。普通用户双击 Windows 版无需安装 Playwright。

```js
await page.waitForFunction(() => {
  const s = window.techabj?.status();
  return s?.loaded && !s.busy && !s.unapplied;
});
const review = await page.evaluate(() => {
  const api = window.techabj;
  if (api.version !== 1) throw Error("Unsupported workbench API");
  const model = api.inspect();
  const plan = api.draft();
  return { robot: model.robot, ...api.preview(plan) };
});
console.log(review);
```

上例停在预览。用户确认并完成重扫后，关闭预览并重新检查模型，再保存下载文件。

```js
await page.waitForFunction(() => {
  const s = window.techabj.status();
  return s.loaded && !s.busy && !s.unapplied;
});
const check = await page.evaluate(() => window.techabj.inspect().ros2);
if (check.errors.length) throw Error(check.errors.join("\n"));
const download = page.waitForEvent("download");
await page.evaluate(() => window.techabj.exportRos2("demo_description"));
await (await download).saveAs("demo_description.zip");
```

浏览器只支持点击时，可以使用 `#ros-open`、`#ros-recommend`、`#ros-preview`、`#agent-panel summary`、`#agent-plan`、`#agent-preview`、`#ros-result`、`#ros-apply`、`#ros-close`、`#ros-report` 和 `#ros-download`。`#ros-apply` 仅在有有效差异时启用。填写表单、修改文本或更换模型后需要重新预览。

## 检查多关节组合干涉

在页面中展开 **安全范围结果 → 组合干涉**。点零件名可在树和检查器里定位，展开样本可查看关节读数。视口会框出所选零件当前可见的几何体。隐藏状态、姿态和关节限位保持不变。如果当前模式没有可见几何，请切换视觉模型或碰撞体并检查小眼睛。

在浏览器代理中，先等 `busy` 为 false。下面只读取模型，适合接在上面的等待步骤之后。

```js
const reviewContacts = await page.evaluate(() => {
  const scan = window.techabj.inspect().analysis.workspace;
  if (!scan?.comparisonPairs) return { checked: false };
  return {
    checked: true,
    rejected: scan.collisionCount,
    samples: scan.sampleCount,
    pairs: scan.firstContacts.map(({ linkA, linkB, type, count, firstSample }) =>
      ({ linkA, linkB, type, count, firstSample })),
  };
});
console.log(reviewContacts);
```

`analysis.workspace.firstContacts` 同时保存在模型报告和 ROS 2 包的 `workbench.json`。每个被拒绝的样本仅记录检测顺序中的第一对，按零件和相交类型汇总。`firstSample` 从 1 开始，`pose` 是该样本的关节值副本。`surface` 表示表面相交，`containment` 表示实体包含。移动关节用米，转动关节用弧度。没有可比较碰撞对时，不能把零次碰撞解读为通过检查。不要把样本姿态用于驱动设备。

## 用两件 STL 建立关节

下面的虚构示例假定两件 STL 都使用同一个 CAD 装配坐标系，第二个零件绕穿过 `[0.05,0,0]` 的负 Z 轴转动。示例数值只用于测试。请把 `revision` 换为当前模型的实际值，所有部件名以 `inspect()` 返回结果为准。

```json
{
  "version": 1,
  "revision": "REPLACE_WITH_CURRENT_REVISION",
  "normalizeAxes": true,
  "preserveAssembly": true,
  "collision": true,
  "inertia": true,
  "defaults": {},
  "joints": [
    {
      "name": "part_02_mount",
      "parent": "part_01",
      "type": "revolute",
      "xyz": [0.05, 0, 0],
      "rpy": [0, 0, 0],
      "axis": [0, 0, -1],
      "lower": -0.5,
      "upper": 0.5,
      "velocity": 1.2,
      "effort": 5
    }
  ],
  "masses": [{ "name": "part_02", "kg": 0.1 }]
}
```

- `version` 和 `revision` 必填。重新加载、修改 URDF 或应用方案后，旧修订号会失效。一个方案中同名目标只能出现一次。禁止额外字段、非有限数字、零向量、循环父链和不兼容的从动关节改动。
- `joints` 针对已有 Joint，支持 `fixed`、`revolute`、`continuous`、`prismatic`。`xyz` 用米，`rpy` 用弧度，按 Rz × Ry × Rx 组合。`axis` 采用关节坐标系，工作台会单位化并保留符号。转动和移动关节需要上下限，连续关节不接受位置上下限。切换角度与长度单位时会清除旧限制。
- `preserveAssembly` 在关节零位换算视觉、碰撞和惯性原点。若 CAD 网格已各自以关节为原点，通常关闭此项并明确输入装配变换。此选项不能重建未提供的装配约束。
- `defaults.angular` 与 `defaults.linear` 可分别提供正的 `velocity` 和 `effort`，只填空缺。转动使用 rad/s 和 N·m，直线使用 m/s 和 N。显式指定的关节参数优先。
- `collision` 将视觉几何复制给缺碰撞体的 Link。`inertia` 使用非零质量和视觉包围盒估算缺失惯量。`masses` 用 kg，已有可用惯量时按质量比例缩放。估算过程可能重设惯性原点，请对照实际质心复核。
- `analysis.ranges` 记录扫描区间、采样步数、起始值和实际写入值。`analysis.workspace.bounds` 按末端给出世界坐标下 X、Y、Z（m）和 Roll、Pitch、Yaw（rad）的采样最小值与最大值。欧拉角跨过 ±π 时，区间可能看起来很宽。各分量独立取极值，不能由此推断任意组合都可达。无可比较碰撞对时，仅参考运动学结果。
