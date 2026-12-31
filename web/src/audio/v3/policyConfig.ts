/** V3 自动过渡的运行策略开关。改动版本号以便诊断记录与旧预设区分。 */
export const V3_POLICY_CONFIG = Object.freeze({
  version: 'v3-transition-policy-2026.12-1',
  /** 用实际六轨运动/低频/相干特征安排分层换手。关闭即走原等功率兼容路径。 */
  layerBalance: true,
  /** 多句声学衔接；关闭或缺少验证信息时走旧的末句/首句匹配。 */
  vocalThread: true,
  /** 1.5%–4% 固定拉伸只完成实现和夹具验证，真实听音校准前保持关闭。 */
  experimentalTempoStretch: false,
  /** 六轨共享预拉伸，不做滑速。 */
  fixedRateOnly: true,
});

