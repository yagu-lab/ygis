/** コマンドの登録：水流・集水域解析 */
import { batchTool, streamsTool } from '../processing/hydrology.js';
import { runTool } from './run-tool.js';

export function registerHydrologyCommands(app) {
  const { commands, project, selection, hydrology, waterFlow, mapTools: { tools, basin } } = app, isUsable = () => !!hydrology.choice;
  commands.register('hydrology', { label: '水流・集水域解析', short: '水流・集水域', icon: 'hydrology', hint: 'パネルを開きます。DEM から、谷線・集水域（流域界）と面積・水の流れを求めます', enabled: isUsable, checked: () => app.docks.isVisible('hydrology'), run: () => app.docks.toggle('hydrology') });
  commands.register('basinTool', { label: '地点の集水域', hint: '地図をクリックした地点の、集水域と面積を求めます', enabled: isUsable, checked: () => tools.isUsing(basin), run: () => tools.toggle(basin) });
  commands.register('makeStreams', { label: '谷線を作成…', hint: '水の集まる谷を、線のレイヤにします', enabled: isUsable, run: () => runTool(streamsTool(hydrology, project), app) });
  commands.register('makeBasins', { label: '集水域を一括で作成…', hint: '点のレイヤの、すべての点の集水域を、まとめて求めます', enabled: () => isUsable() && !!hydrology.points, run: () => runTool(batchTool(hydrology, project, hydrology.points, selection), app) });
  commands.register('addFlow', { label: '水の流れをレイヤに追加', short: 'レイヤに追加', hint: '選んでいる DEM の上を、雨水が流れ下る様子を、粒の動きで見せます', enabled: isUsable, run: () => waterFlow.add() });
}
