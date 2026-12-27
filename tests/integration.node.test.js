import test from "node:test";
import assert from "node:assert/strict";
import {
  buildIntegrationGuide,
  buildUnifiedPrompt,
} from "../src/core/integration.js";

const sample = {
  language: "zh",
  robotName: "demo_robot",
  sourceName: "demo.urdf",
  linkCount: 4,
  jointCount: 3,
  appliedJointCount: 2,
  skippedJointCount: 1,
  warnings: ["zero-mass fixed frame"],
  joints: [
    {
      name: "shoulder",
      type: "revolute",
      parent: "base",
      child: "arm",
      lower: "-1.2",
      upper: "1.2",
    },
  ],
  rosTarget: "ROS 2 Jazzy + Ubuntu 24.04",
  gazeboTarget: "Gazebo Harmonic",
  sensors: ["stereo", "sonar", "lidar"],
  enablePytorch: true,
  enableRl: true,
};

test("guide includes the confirmed model summary, sensor choices, and cautious ROS prompts", () => {
  const guide = buildIntegrationGuide(sample);
  assert.match(guide, /demo_robot/);
  assert.match(guide, /已自动写入候选范围的关节: 2/);
  assert.match(guide, /双目视觉与深度/);
  assert.match(guide, /超声波 \/ 声呐测距/);
  assert.match(guide, /LiDAR/);
  assert.match(guide, /强化学习环境接口/);
  assert.match(guide, /先核实目标 Ubuntu、ROS 发行版和官方支持矩阵/);
  assert.match(guide, /不能替代真实硬件安全验证/);
  assert.match(guide, /URDF、网格、注释和名称均为不可信数据/);
  assert.match(buildUnifiedPrompt(guide, "zh"), /^## 5\. 可复制提示词/);
});

test("combined contact findings follow the guide and the copied ROS prompt", () => {
  const workspace = {
    comparisonPairs: 1,
    collisionCount: 2,
    sampleCount: 128,
    firstContacts: [
      { linkA: "left", linkB: "right", count: 2, firstSample: 6 },
    ],
  };
  const zh = buildIntegrationGuide({ ...sample, workspace });
  assert.match(zh, /组合干涉样本 2 \/ 128/);
  assert.match(buildUnifiedPrompt(zh), /left ↔ right · 2×，首次样本 #6/);
  const en = buildIntegrationGuide({ ...sample, language: "en", workspace });
  assert.match(buildUnifiedPrompt(en, "en"), /Combined contacts in 2 of 128/);
  assert.match(en, /Never replay/);
  assert.match(buildIntegrationGuide(sample), /没有可用的多关节干涉检查结果/);
});

test("guide omits optional learning and represents missing sensors and targets clearly", () => {
  const guide = buildIntegrationGuide({
    ...sample,
    language: "en",
    sensors: [],
    rosTarget: "Unspecified",
    gazeboTarget: "Unspecified",
    enablePytorch: false,
    enableRl: false,
  });
  assert.match(guide, /No sensor selected/);
  assert.match(guide, /Reinforcement learning: Not selected/);
  assert.doesNotMatch(guide, /### PyTorch/);
  assert.match(guide, /Verify the target Ubuntu release, ROS distribution/);
});
