// Indices are persisted by the settings panel. Keep the original slots stable.
function design(name: string, slope: number, route: number, entry: number, lettering: number, finish: number, dark = false) {
  return { name, slope, route, entry, lettering, finish, dark };
}

export const designs = [
  design('主副标题', -0.081, 1, 5, 1, 1),
  design('弧形轨道', -0.049, 0, 2, 4, 3, true),
  design('阶梯跳格', -0.064, 1, 6, 3, 2),
  design('双斜带', -0.134, 3, 1, 2, 2),
  design('放射', 0.042, 2, 3, 5, 3),
  design('左右分栏', 0, 1, 7, 7, 1),
  design('叠印', -0.069, 7, 4, 6, 4, true),
  design('波浪', 0, 4, 9, 4, 1),
  design('棋盘', 0, 1, 8, 3, 2),
  design('竖排', 0, 7, 6, 6, 1),
  design('阶梯', 0, 3, 10, 1, 2, true),
  design('胶囊', -0.093, 0, 7, 2, 2),
  design('折角', 0.067, 2, 11, 5, 3, true),
  design('错版', -0.046, 1, 4, 7, 2),
  design('竞速箭阵', -0.115, 1, 7, 8, 2),
  design('彩虹拱门', 0, 7, 6, 9, 1),
  design('中轴对页', 0.048, 4, 8, 8, 2),
  design('扇形字牌', -0.055, 0, 9, 10, 2),
  design('透视走廊', 0, 2, 11, 11, 3, true),
  design('折线接力', 0, 3, 10, 9, 1),
  design('花瓣聚光', -0.092, 0, 2, 10, 3, true),
  design('斜切拼版', 0.081, 4, 12, 11, 2),
  design('闪电断层', -0.108, 3, 12, 8, 2),
  design('方格活字', 0, 5, 8, 3, 2),
  design('巨字分栏', 0, 1, 7, 6, 2),
  design('菱形叠版', -0.055, 6, 11, 5, 3, true),
  design('折纸阶梯', 0.041, 3, 4, 3, 2),
  design('尖峰字阵', 0, 4, 6, 9, 1),
  design('矩阵索引', 0, 5, 5, 7, 2),
  design('纵横拼接', 0, 7, 10, 6, 1, true),
  design('漫画分镜', -0.055, 5, 8, 7, 2),
  design('重音聚焦', 0, 6, 3, 5, 1, true),
  design('斜向百叶', -0.155, 3, 7, 8, 2),
  design('十字拼字', 0, 7, 5, 6, 2),
  design('风琴折面', 0, 1, 4, 3, 2, true),
  design('倒三角', 0, 2, 6, 11, 2),
  design('拉链咬合', 0.046, 5, 10, 9, 2),
  design('剪报拼贴', -0.062, 4, 2, 1, 2),
  design('折返赛道', 0, 3, 1, 2, 2, true),
  design('巨字压轴', -0.034, 6, 11, 6, 3),
  design('字阶标本', -0.018, 5, 8, 5, 3),
  design('节拍字谱', 0, 4, 2, 5, 2, true),
  design('切片字带', -0.026, 3, 8, 5, 2),
  design('轴测字梁', 0.022, 4, 9, 5, 2, true),
  design('回字回廊', 0, 7, 5, 6, 2),
  design('模数切格', 0, 5, 4, 5, 2, true),
  design('挤出活字', -0.02, 5, 8, 6, 3),
  design('齐边字墙', 0, 1, 7, 4, 2, true),
];

export const angular = (shape: number) => shape >= 22 || [3, 6, 10, 13, 14, 18, 21].includes(shape);
export const isStrip = (shape: number) => [3, 11, 14, 16, 21, 22, 26, 30, 32, 34, 35, 38].includes(shape);
export const isTile = (shape: number) => [2, 8, 13, 17, 23, 36, 37].includes(shape);
export const exits = ['自动搭配', '顺镜掠出', '对折收拢', '分轨抽离', '纵深回收', '关闭'];

export const entries = [
  '自动搭配', '斜向滑入', '旋转落位', '纵深冲入', '折叠展开', '错位拼合', '上下落位',
  '横向对冲', '四角切入', '弧线回旋', '折线急转', '远近交错', '斜切俯冲',
];
export const lettering = [
  '跟随排版', '软弹跳入', '沿行滑入', '折页翻转', '弧线甩入', '纵深冲入', '上推揭字', '分片合字',
  '两侧掠入', '高低弹降', '旋轨归位', '远景飞近',
];
export const idles = ['自动搭配', '追光进度', '逐字盖印', '跟读跳动', '符号词牌', '关闭'];
