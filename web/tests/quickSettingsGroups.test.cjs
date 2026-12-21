// 快捷设置按当前页签创建控件。检验分组、控件顺序及昂贵的构造调用所属分支。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

const source = fs.readFileSync(path.resolve(__dirname, '../src/ui/app.ts'), 'utf8');
const start = source.indexOf('private renderQuickBody(');
const end = source.indexOf('private quickDownloadView(', start);
const tree = ts.createSourceFile('quick.ts', 'class App {' + source.slice(start, end) + '}', ts.ScriptTarget.Latest, true);
const groups = {
  play: ['音量', '扬声器输出', '原生音频输出', '播放模式', '播放速度', '自动播放', '媒体键始终控制', '桌面歌词', '系统媒体控制'],
  sound: ['音质', '均衡器', '播放/暂停渐变', '人声保留淡出', '响度均衡', '夜间模式'],
  preview: ['悬停试听延迟', '预听起点', '最长试听时长', '试听音量', '点击接管续播'],
  transition: ['过渡时长模式', '过渡时长数值', '过渡风格', '无缝衔接', '手动切歌过渡', '歌词衔接'],
};
const statements = tree.statements[0].members[0].body.statements;
function calls(node, name) {
  const result = [];
  function visit(n) {
    if (ts.isCallExpression(n) && n.expression.getText(tree) === name) result.push(n);
    ts.forEachChild(n, visit);
  }
  visit(node);
  return result;
}

for (const [key, titles] of Object.entries(groups)) {
  test('快捷设置只构造当前分类的控件 ' + key, () => {
    const branch = statements.find(n => ts.isIfStatement(n) && n.expression.getText(tree) === "this.quickTab === '" + key + "'");
    const nodes = key === 'transition' ? statements.filter(n => !ts.isIfStatement(n)) : branch.thenStatement.statements;
    if (branch) assert.ok(ts.isReturnStatement(nodes.at(-1)), '切页后不应继续构造其他分类');
    const actual = nodes.flatMap(n => calls(n, 'grid.append')).flatMap(call => call.arguments.map(arg => arg.arguments[0].text));
    assert.deepEqual(actual, titles);
    for (const [name, owner] of [['createAppOutputControl', 'play'], ['createEqCurve', 'sound']]) {
      assert.equal(nodes.flatMap(n => calls(n, name)).length, key === owner ? 1 : 0);
    }
  });
}
