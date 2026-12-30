/** KML を作る：面の外周だけの、素直な形。ドローンの飛行計画のソフト・Google Earth・QGIS で、そのまま開ける */
import { signedArea } from '../core/geometry.js';

const DIGITS = 8;                      // 緯度・経度の小数のけた数（約 1 mm）
const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;' };
/** XML に書ける形にする（書けない制御文字は除く） */
const escape = (text) => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/[&<>]/g, (letter) => ENTITIES[letter]);
/** 外側の輪は、反時計回りにする（KML の決まり） */
const outward = (ring) => (signedArea(ring) < 0 ? ring.toReversed() : ring);

const placemark = ({ name, ring }) => `    <Placemark>
      <name>${escape(name)}</name>
      <Polygon>
        <outerBoundaryIs>
          <LinearRing>
            <coordinates>${outward(ring).map(([lon, lat]) => `${lon.toFixed(DIGITS)},${lat.toFixed(DIGITS)},0`).join(' ')}</coordinates>
          </LinearRing>
        </outerBoundaryIs>
      </Polygon>
    </Placemark>`;

/** title：全体の名前、areas = [{ name, ring（[経度, 緯度] の輪。始点と終点は同じ） }] → KML の文字 */
export const writeKml = (title, areas) => `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>${escape(title)}</name>
${areas.map(placemark).join('\n')}
  </Document>
</kml>
`;
