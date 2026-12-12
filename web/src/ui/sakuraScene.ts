/// <reference types="vite/client" />
import page from '../../../SakuraTown/index.html?raw';
import license from '../../../SakuraTown/LICENSE?raw';
import three from '../../../SakuraTown/three.min.js?raw';
import canal from '../../../SakuraTown/canal.js?raw';
import banks from '../../../SakuraTown/banks.js?raw';
import district from '../../../SakuraTown/district.js?raw';
import vines from '../../../SakuraTown/vines.js?raw';
import town from '../../../SakuraTown/town.js?raw';

// Only bundled sources go into srcdoc. Player text goes straight to Canvas via present().
const scripts: Record<string, string> = { 'three.min': '/*\n' + license + '\n*/\n' + three, canal, banks, district, vines, town };
export default page.replace('<body>', '<body class="clean" data-zilux>')
  .replace(/<script src="([\w.]+)\.js"><\/script>/g, (_, name) =>
    '<script>' + scripts[name].replace(/<\/script/gi, '<\\/script') + '</script>');
