/**
 * グラフィック機能（GPU）で動く描画プログラム。
 *  標高の表をそのまま渡し、画面の1点ごとに色と陰影を計算する。2D と 3D で同じものを使うので、切り替えても色が変わらない。
 *  DEM の中の位置は「セル座標」（左上の角が 0,0・右へ +x・下へ +y）で扱う。
 */
import { NODATA_LIMIT, NODE_CELLS } from '../io/dem-format.js';
import { MOST_CLASSES, RAMP_STEPS } from './color-ramps.js';

const HEAD = /* glsl */`
  precision highp float;
  precision highp int;
  precision highp sampler2D;
`;

/**
 * 高さの表の読み方。CANOPY：地面（DEM）の上に重ねて描くとき。uGround に、下の地面の表が入る。
 */
const ELEVATION = HEAD + /* glsl */`
  uniform sampler2D uElev;    // 標高（縮小した表を段階ごとに持つ）
  uniform ivec2 uSize;        // セルの数
  uniform int uTop;           // 一番小さい表の段階
  const float LIMIT = ${NODATA_LIMIT.toFixed(1)};

  float fetchZ(sampler2D map, ivec2 size, ivec2 c, int level) {
    ivec2 last = max(size >> level, ivec2(1)) - 1;
    return texelFetch(map, clamp(c, ivec2(0), last), level).r;
  }
  float cellZ(ivec2 c, int level) { return fetchZ(uElev, uSize, c, level); }

  // まわり4セルの平均。標高のない所では、より粗い表の値で補う（縁に壁のような面を作らないため）
  float blend(sampler2D map, ivec2 size, int top, vec2 p, int level, float missing) {
    for (int l = min(level, top); l <= top; l++) {
      vec2 q = p / float(1 << l) - 0.5;
      vec2 f = fract(q);
      ivec2 i = ivec2(floor(q));
      vec4 z = vec4(fetchZ(map, size, i, l), fetchZ(map, size, i + ivec2(1, 0), l), fetchZ(map, size, i + ivec2(0, 1), l), fetchZ(map, size, i + ivec2(1, 1), l));
      vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y) * step(LIMIT, z);
      float total = w.x + w.y + w.z + w.w;
      if (total > 0.001) return dot(z, w) / total;
    }
    return missing;
  }

  #ifdef CANOPY
    uniform bool uOnGround;       // 下に地面の表があるか
    uniform sampler2D uGround;
    uniform ivec2 uGroundSize;
    uniform int uGroundTop;
    uniform vec2 uGroundOrigin, uGroundCell;
    uniform float uGroundLevel;   // 地面の表がないときの、地面の高さ
    vec2 groundCell(vec2 place) { return (place - uGroundOrigin) / uGroundCell; }
    float groundZ(vec2 cell, int level) { return uOnGround ? blend(uGround, uGroundSize, uGroundTop, cell, level, uGroundLevel) : uGroundLevel; }
  #endif
`;

/**
 * 地形の頂点：カメラに近い区画ほど細かく。段階の境目は少しずつ形を変えて（morph）、継ぎ目をなくす。
 *  DRAPE：背景図を貼るとき。地面の位置から、タイルの中の位置（uv）も求める。
 *  CANOPY：地面の上に重ねるとき。uStand なら木の高さだけ持ち上げ、そうでなければ地面の高さに置く。
 *  ONTO ：地面に貼るとき。区画と網目は、自分のものではなく、地面のものを使う（GRID_〜 で切り替える）。
 *  WALL ：DEM の縁から下ろす壁。position.z は「辺の番号（西・北・東・南）× 2 ＋（0＝上・1＝下）」。
 *  どのレイヤを塗るときも同じ地面になるよう、位置の計算（gl_Position）は必ず共通にする（invariant）。
 */
export const TERRAIN_VERTEX = ELEVATION + /* glsl */`
  invariant gl_Position;
  in vec3 aNode;              // 区画の左上のセル座標（x, y）と段階
  uniform vec2 uOrigin;       // 左上の角の位置
  uniform vec2 uCell;         // セルの大きさ m
  uniform float uBase;        // 高さ 0 とする標高
  uniform float uExaggeration;
  uniform vec3 uEye;          // カメラの位置（y は地面からの高さ）
  uniform float uRange;       // 段階 0 と 1 を切り替える距離
  out vec2 vCell;
  #ifdef CANOPY
    uniform float uGroundRange;   // 地面の uRange
    uniform bool uStand;
    out vec2 vGroundCell;
    out vec2 vPlace;
  #endif
  #ifdef DRAPE
    uniform vec3 uTile;       // タイルの中心（x, z）と大きさ m
    uniform vec2 uFit[6];     // 位置 → uv の変換（2次式の係数）
    out vec2 vUv;
  #endif
  #ifdef WALL
    uniform float uFloor;     // 壁の下端の高さ
    out float vDepth;         // 壁の上端からの深さ m
  #endif

  #ifdef ONTO
    #define GRID_MAP uGround
    #define GRID_SIZE uGroundSize
    #define GRID_TOP uGroundTop
    #define GRID_ORIGIN uGroundOrigin
    #define GRID_CELL uGroundCell
    #define GRID_RANGE uGroundRange
  #else
    #define GRID_MAP uElev
    #define GRID_SIZE uSize
    #define GRID_TOP uTop
    #define GRID_ORIGIN uOrigin
    #define GRID_CELL uCell
    #define GRID_RANGE uRange
  #endif

  float heightAt(vec2 p, int level) { return blend(GRID_MAP, GRID_SIZE, GRID_TOP, p, level, uBase); }

  vec2 cellAt(vec2 grid, float size) {
    return clamp(aNode.xy + grid * size - 0.5, vec2(0.0), vec2(GRID_SIZE));
  }

  void main() {
    int level = int(aNode.z);
    float size = float(1 << level);
    vec2 ground = GRID_ORIGIN + cellAt(position.xy, size) * GRID_CELL;
    float distanceToEye = length(vec3(ground.x - uEye.x, uEye.y, ground.y - uEye.z));
    float far = GRID_RANGE * size * 2.0;
    float morph = clamp((distanceToEye / far - 0.75) / 0.25, 0.0, 1.0);
    vec2 cell = cellAt(position.xy - mod(position.xy, 2.0) * morph, size);
    float z = mix(heightAt(cell, level), heightAt(cell, level + 1), morph);
    vCell = cell;
    ground = GRID_ORIGIN + cell * GRID_CELL;
    #ifdef CANOPY
      vPlace = ground;
      #ifdef ONTO
        vGroundCell = cell;
        vCell = (ground - uOrigin) / uCell;
      #else
        vGroundCell = groundCell(ground);
        z = (uStand ? max(z, 0.0) : 0.0) + groundZ(vGroundCell, int(max(log2(distanceToEye / uGroundRange), 0.0)));
      #endif
    #endif
    float height = (z - uBase) * uExaggeration;
    #ifdef WALL
      int side = int(position.z) / 2;
      vec2 last = aNode.xy + size * ${NODE_CELLS.toFixed(1)};
      bool edge = side == 0 ? aNode.x == 0.0 : side == 1 ? aNode.y == 0.0 : side == 2 ? last.x >= float(uSize.x) : last.y >= float(uSize.y);
      if (!edge) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }     // DEM の内側の辺には、壁を作らない
      vDepth = mod(position.z, 2.0) * (height - uFloor);
      height -= vDepth;
    #endif
    gl_Position = projectionMatrix * viewMatrix * vec4(ground.x, height, ground.y, 1.0);
    #ifdef DRAPE
      vec2 t = (ground - uTile.xy) / uTile.z;
      vUv = uFit[0] + uFit[1] * t.x + uFit[2] * t.y + uFit[3] * t.x * t.x + uFit[4] * t.x * t.y + uFit[5] * t.y * t.y;
    #endif
  }
`;

const SURFACE = ELEVATION + /* glsl */`
  in vec2 vCell;
  out vec4 outColor;
  uniform vec2 uCell;         // セルの大きさ m

  // 画面の1点に入るセルの数に合わせた、標高の表の段階（引いて見たときのちらつき防止）
  float detail() {
    vec2 dx = dFdx(vCell), dy = dFdy(vCell);
    return clamp(0.5 * log2(max(abs(dx.x * dy.y - dx.y * dy.x), 1e-9)), 0.0, float(uTop));
  }
  bool isEmpty(int level) { return cellZ(ivec2(floor(vCell / float(1 << level))), level) < LIMIT; }

  // DEM どうしが重なる所：上にある DEM の面だけを使うので、下の DEM の面には何も描かない
  uniform sampler2D uCover;
  uniform int uCoverStep;
  bool isCovered(vec2 cell) {
    ivec2 c = ivec2(floor(cell)) / uCoverStep;
    return texelFetch(uCover, clamp(c, ivec2(0), textureSize(uCover, 0) - 1), 0).r > 0.5;
  }

  #ifdef CANOPY
    in vec2 vGroundCell;
    in vec2 vPlace;
    uniform float uLeast;     // 森の立体化で、これより低い木は描かない m（使わないときは 0）
    float treeAt(vec2 cell, int level) { return blend(uElev, uSize, uTop, cell, level, 0.0); }
    bool isHole(int level) {
      #ifdef ONTO
        if (any(lessThan(vCell, vec2(0.0))) || any(greaterThanEqual(vCell, vec2(uSize)))) return true;     // 地面のうち、このラスタの範囲の外
      #endif
      if (isEmpty(level)) return true;
      if (uOnGround) {        // 地面のない所には、載せない
        ivec2 g = ivec2(floor(vGroundCell));
        if (any(lessThan(g, ivec2(0))) || any(greaterThanEqual(g, uGroundSize)) || fetchZ(uGround, uGroundSize, g, 0) < LIMIT || isCovered(vGroundCell)) return true;
      }
      return uLeast > 0.0 && treeAt(vCell, level) < uLeast;
    }
  #else
    bool isHole(int level) { return isEmpty(level) || isCovered(vCell); }
  #endif
`;

/** 奥行きだけを描く（3D で最初に描き、山の裏側に隠れる所を塗らないようにする）。CUT：手前に塗る面（uAbove）に値のある所を抜く */
export const DEPTH_FRAGMENT = SURFACE + /* glsl */`
  #ifdef CUT
    uniform vec2 uOrigin;
    uniform sampler2D uAbove;
    uniform ivec2 uAboveSize;
    uniform vec2 uAboveOrigin, uAboveCell;
    bool isUnder() {
      ivec2 c = ivec2(floor((uOrigin + vCell * uCell - uAboveOrigin) / uAboveCell));
      return all(greaterThanEqual(c, ivec2(0))) && all(lessThan(c, uAboveSize)) && fetchZ(uAbove, uAboveSize, c, 0) >= LIMIT;
    }
  #else
    bool isUnder() { return false; }
  #endif
  void main() {
    if (isHole(int(detail())) || isUnder()) discard;
    outColor = vec4(0.0);
  }
`;

/** DEM の縁の壁：地面の断面のような、土の色 */
export const WALL_FRAGMENT = SURFACE + /* glsl */`
  in float vDepth;
  void main() {
    if (isHole(0)) discard;
    vec2 x = vec2(dFdx(vCell.x), dFdy(vCell.x)), y = vec2(dFdx(vCell.y), dFdy(vCell.y));
    float light = dot(x, x) > dot(y, y) ? 1.0 : 0.86;     // 向きによって明るさを変え、角を分かりやすくする
    outColor = vec4(mix(vec3(0.63, 0.57, 0.48), vec3(0.47, 0.43, 0.38), smoothstep(0.0, 60.0, vDepth)) * light, 1.0);
  }
`;

/** 色の表（color-ramps.js）の、割合 t（0〜1）の横の位置 */
const RAMP_PLACE = /* glsl */`
  float rampPlace(float t) { return t * (${(RAMP_STEPS - 1).toFixed(1)} / ${RAMP_STEPS.toFixed(1)}) + 0.5 / ${RAMP_STEPS.toFixed(1)}; }
`;

/** 塗り分け（連続・階級区分）・陰影 */
export const RELIEF_FRAGMENT = SURFACE + RAMP_PLACE + /* glsl */`
  uniform int uMode;          // 0 陰影＋塗り分け ／ 1 塗り分け ／ 2 陰影
  uniform sampler2D uRamp;
  uniform vec2 uStretch;      // 連続の色を割り当てる値の範囲（最低, 最高）
  uniform int uClasses;       // 階級の数（0 なら、連続の色で塗る）
  uniform float uLimits[${MOST_CLASSES - 1}];     // 階級の境界の値
  uniform vec3 uColors[${MOST_CLASSES}];
  uniform vec3 uLight;        // 光の来る向き（東, 北, 上）
  uniform float uStrength;
  uniform float uOpacity;

  vec3 rampColor(float value) { return texture(uRamp, vec2(rampPlace((value - uStretch.x) / max(uStretch.y - uStretch.x, 0.001)), 0.5)).rgb; }

  // 階級の色は、まわりとならさず、セルの値そのもので決める（となりとの境目に、実際にはない階級の色の筋を出さないため）
  float cellValue(int level) { return cellZ(ivec2(floor(vCell / float(1 << level))), level); }
  vec3 classColor(float lod) {
    float value = cellValue(min(int(lod + 0.5), uTop));
    if (value < LIMIT) value = cellValue(int(lod));
    int k = 0;
    while (k < uClasses - 1 && value > uLimits[k]) k++;
    return uColors[k];
  }

  // 標高のないセルは、すぐ隣の標高で代用する
  float fill(float z, float center) { return z < LIMIT ? center : z; }

  // 標高と傾き（東向き・南向き）。画面の1点がセルより小さいときも、なめらかにつなぐ
  vec3 surface(vec2 p, int level) {
    float size = float(1 << level);
    float center = cellZ(ivec2(floor(p / size)), level);
    vec2 q = p / size - 0.5;
    vec2 f = fract(q);
    ivec2 i = ivec2(floor(q));
    #define Z(dx, dy) fill(cellZ(i + ivec2(dx, dy), level), center)
    float n0 = Z(0, -1), n1 = Z(1, -1);
    float a0 = Z(-1, 0), a1 = Z(0, 0), a2 = Z(1, 0), a3 = Z(2, 0);
    float b0 = Z(-1, 1), b1 = Z(0, 1), b2 = Z(1, 1), b3 = Z(2, 1);
    float s0 = Z(0, 2), s1 = Z(1, 2);
    float z = mix(mix(a1, a2, f.x), mix(b1, b2, f.x), f.y);
    float east = mix(mix(a2 - a0, a3 - a1, f.x), mix(b2 - b0, b3 - b1, f.x), f.y);
    float south = mix(mix(b1 - n0, b2 - n1, f.x), mix(s0 - a1, s1 - a2, f.x), f.y);
    return vec3(z, vec2(east, south) / (2.0 * size * uCell));
  }

  void main() {
    float lod = detail();
    int level = int(lod);
    if (isHole(level)) discard;
    vec3 s = surface(vCell, level);
    if (fract(lod) > 0.01 && !isEmpty(level + 1)) s = mix(s, surface(vCell, level + 1), fract(lod));

    vec2 slope = s.yz * (1.0 + 0.12 * lod);   // 縮小すると起伏がならされる分を、少しだけ補う
    vec3 normal = normalize(vec3(-slope.x, slope.y, 1.0));
    float shade = max(dot(normal, uLight), 0.0);
    vec3 color;
    if (uMode == 2) {
      color = vec3(clamp(uLight.z + (shade - uLight.z) * uStrength, 0.0, 1.0));
    } else {
      color = uClasses > 0 ? classColor(lod) : rampColor(s.x);
      if (uMode == 0) {
        float light = shade / uLight.z;       // 平らな所が 1
        color = light < 1.0 ? color * max(1.0 - (1.0 - light) * 0.74 * uStrength, 0.0)   // 日かげも真っ黒にはしない
                            : mix(color, vec3(1.0), min((light - 1.0) * 0.55 * uStrength, 1.0));
      }
    }
    outColor = vec4(color, uOpacity);
  }
`;

/**
 * 森：木の高さの表から、樹冠の盛り上がり・すき間の暗さ・日かげ・葉のざらつきを付けて、森らしく見せる。
 *  明るさは、まわりの平均の高さとの差（てっぺんは明るく、谷間は暗く）と、光の向き、ほかの木の影で決める。
 *  色は、木の高さと、天然林・人工林の見分けの結果（uSpecies：0 天然林〜1 人工林）で決める。
 */
export const FOREST_FRAGMENT = SURFACE + RAMP_PLACE + /* glsl */`
  uniform sampler2D uForest;  // 色の表。1行目は天然林、2行目は人工林
  uniform float uTallest;     // 一番高い木の色を使う高さ m
  uniform sampler2D uSpecies;
  uniform vec2 uSpeciesScale;
  uniform float uBoundary;    // 見分けの境目（これより小さい所が天然林）
  uniform vec3 uLight;
  uniform float uStrength;
  uniform float uOpacity;
  const float CROWN = 1.6, STAND = 7.0;     // 枝先のまとまり・木1本分の広がり m
  const int SHADOW_STEPS = 10;

  float random(vec2 p) {
    p = fract(p * vec2(0.1031, 0.1030));
    p += dot(p, p.yx + 33.33);
    return fract((p.x + p.y) * p.x * 7.13 + p.y * 3.7);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(random(i), random(i + vec2(1.0, 0.0)), f.x), mix(random(i + vec2(0.0, 1.0)), random(i + 1.0), f.x), f.y);
  }

  // 縮小した表の段階 lod でならした木の高さ。1点を塗るのに何十回も読むので、グラフィック機能の補間が使えるとき（SMOOTH）は、それで1回にまとめる
  #ifdef SMOOTH
    float smoothGround(vec2 cell, float lod) { return uOnGround ? textureLod(uGround, cell / vec2(uGroundSize), lod).r : uGroundLevel; }
    float smoothTree(vec2 cell, float lod) {
      return clamp(textureLod(uElev, cell / vec2(uSize), lod).r, 0.0, 120.0);
    }
  #else
    float smoothGround(vec2 cell, float lod) { return groundZ(cell, int(lod + 0.5)); }
    float smoothTree(vec2 cell, float lod) { return treeAt(cell, int(lod + 0.5)); }
  #endif
  vec3 forestColor(float tree) {
    float planted = smoothstep(uBoundary - 0.1, uBoundary + 0.1, texture(uSpecies, vCell * uSpeciesScale).r);
    return texture(uForest, vec2(rampPlace(tree / uTallest), 0.25 + 0.5 * planted)).rgb;
  }
  vec2 slopeAt(float lod) {
    float reach = exp2(lod);
    vec2 x = vec2(reach, 0.0), y = vec2(0.0, reach);
    return vec2(smoothTree(vCell + x, lod) - smoothTree(vCell - x, lod), smoothTree(vCell + y, lod) - smoothTree(vCell - y, lod)) / (2.0 * reach * uCell);
  }
  vec2 groundSlope() {
    if (!uOnGround) return vec2(0.0);
    float reach = max(4.0 / uGroundCell.x, 1.0), lod = log2(reach);
    vec2 x = vec2(reach, 0.0), y = vec2(0.0, reach);
    vec2 slope = vec2(smoothGround(vGroundCell + x, lod) - smoothGround(vGroundCell - x, lod), smoothGround(vGroundCell + y, lod) - smoothGround(vGroundCell - y, lod)) / (2.0 * reach * uGroundCell);
    return slope / max(1.0, length(slope) / 2.0);
  }

  // 葉のざらつき（1m に scale 粒）。切り立った木の側面では、横に引き伸ばされないよう、高さの向きにも粒を並べる
  float leaves(float scale, float tree, vec2 side, float steep) {
    float above = noise(vPlace * scale);
    return steep > 0.0 ? mix(above, side.x * noise(vec2(vPlace.y, tree) * scale) + side.y * noise(vec2(vPlace.x, tree) * scale), steep) : above;
  }

  void main() {
    float lod = detail();
    if (isHole(int(lod))) discard;
    float cell = max(uCell.x, uCell.y), last = float(uTop);
    float crownLod = clamp(max(log2(CROWN / cell), lod + 0.5), 0.0, last), standLod = clamp(max(log2(STAND / cell), lod + 1.5), 0.0, last);
    float tree = smoothTree(vCell, lod), crown = smoothTree(vCell, crownLod), stand = smoothTree(vCell, standLod);

    // 光の当たり方：細かい凹凸はやわらげ、山の斜面の向きも加える
    vec2 slope = slopeAt(max(lod, 0.6)) * 0.35 + slopeAt(crownLod) * 0.75, hill = groundSlope();
    vec2 side = abs(slope) / max(abs(slope.x) + abs(slope.y), 0.001);
    float steep = smoothstep(0.8, 2.2, length(slope));
    slope /= 1.0 + 0.35 * length(slope);
    slope += hill * 0.8;
    vec3 place = vec3(vPlace, tree);
    float width = max(length(dFdx(place)), length(dFdy(place)));                          // 画面の1点が、木の表面で覆う幅 m
    float leaf = 1.0 - smoothstep(0.08, 0.5, width), fine = 0.0, clump = 0.0;             // 葉のざらつきは、近くで見たときだけ
    if (leaf > 0.0) {
      fine = leaves(6.3, tree, side, steep) - 0.5;
      clump = leaves(1.9, tree + 40.0, side, steep) - 0.5;
      slope += (vec2(fine, clump) * 0.7 + vec2(clump, -fine) * 0.7) * leaf;
    }
    float sun = max(dot(normalize(vec3(-slope.x, slope.y, 1.0)), uLight) * 0.85 + 0.15, 0.0) / (uLight.z * 0.85 + 0.15);

    // 太陽の方へたどり、自分より高い木があれば日かげにする
    vec2 toward = vec2(uLight.x, -uLight.y) / max(length(uLight.xy), 0.001);
    float rise = uLight.z / max(length(uLight.xy), 0.001), shadow = 0.0, along = dot(hill, toward);
    for (int k = 1; k <= SHADOW_STEPS; k++) {
      float reach = float(k) * max(0.9, exp2(lod) * cell);
      float over = smoothTree(vCell + toward * reach / uCell, max(lod, 0.8)) + along * reach - (tree + rise * reach);
      shadow = max(shadow, clamp(over / (0.6 + reach * 0.25), 0.0, 1.0));
    }

    float top = clamp((tree - crown) / (0.5 + 0.05 * crown), -1.0, 1.0);                  // 枝先か、枝のすき間か
    float gap = clamp((tree - stand) / (1.5 + 0.18 * stand), -1.0, 1.0);                  // 木のてっぺんか、木と木の谷間か
    float open = clamp(0.80 + 0.20 * top + 0.38 * gap, 0.16, 1.25);

    vec3 color = forestColor(tree);
    float kind = noise(vPlace / 6.5) * 0.65 + noise(vPlace / 2.3 + 9.1) * 0.35 - 0.5;      // 木ごとの色の違い
    color *= vec3(1.0 + 0.34 * kind, 1.0 + 0.14 * kind, 1.0 - 0.10 * kind);
    color *= 1.0 + (fine * 0.55 + clump * 0.6) * leaf;

    float lit = sun * (1.0 - 0.72 * shadow);
    vec3 light = vec3(1.04, 1.00, 0.86) * lit * 0.86 + vec3(0.30, 0.37, 0.42);             // 日ざし（あたたかい色）＋空の明かり（青み）
    color = mix(color, color * light * open, min(uStrength, 1.0));
    if (uStrength > 1.0) color = mix(color, color * color * 1.6, (uStrength - 1.0) * 0.8);
    float peak = max(max(color.r, color.g), max(color.b, 0.001));                          // 日なたが蛍光色に飛ばないよう、明るすぎる所だけを、色合いを保って抑える
    if (peak > 0.6) color *= (0.6 + 0.3 * (1.0 - exp((0.6 - peak) / 0.3))) / peak;
    outColor = vec4(color, uOpacity);
  }
`;

const TILE_IMAGE = /* glsl */`
  in vec2 vUv;
  uniform sampler2D uImage;
  uniform vec3 uWindow;       // 画像の中で使う範囲（左上の u, v と幅）。粗いタイルで代用するときは一部だけを使う
  uniform float uOpacity;
  vec4 tile() {
    vec4 color = texture(uImage, uWindow.xy + clamp(vUv, 0.0, 1.0) * uWindow.z);
    return vec4(color.rgb, color.a * uOpacity);
  }
`;

/** 地形に貼る背景図 */
export const DRAPE_FRAGMENT = SURFACE + TILE_IMAGE + /* glsl */`
  const float EDGE = 1e-4;    // 隣のタイルとの間にすき間ができないよう、わずかに重ねる
  void main() {
    vec4 color = tile();
    bool outside = any(lessThan(vUv, vec2(-EDGE))) || any(greaterThan(vUv, vec2(1.0 + EDGE)));
    if (outside || isHole(int(detail()))) discard;
    outColor = color;
  }
`;

/** 平らに敷く背景図（2D と、3D で DEM のない所）。遠くは uFade の範囲で消えていく */
export const FLAT_TILE_VERTEX = HEAD + /* glsl */`
  uniform float uLevel;
  out vec2 vUv;
  out vec2 vGround;
  void main() {
    vUv = uv;
    vGround = position.xz;
    gl_Position = projectionMatrix * viewMatrix * vec4(position.x, uLevel, position.z, 1.0);
  }
`;
export const FLAT_TILE_FRAGMENT = HEAD + TILE_IMAGE + /* glsl */`
  in vec2 vGround;
  out vec4 outColor;
  uniform vec4 uFade;         // 中心 x, z と、消え始め・消え終わりの半径 m
  void main() {
    outColor = tile();
    outColor.a *= 1.0 - smoothstep(uFade.z, uFade.w, length(vGround - uFade.xy));
  }
`;

const MARK = HEAD + /* glsl */`
  uniform vec2 uViewport;     // 画面の大きさ px
  uniform float uBase, uExaggeration;
  uniform float uNear;        // これより手前は描かない
  uniform float uLift;        // 地面に埋もれないよう、カメラの方へ寄せる割合（画面の上での位置は変わらない）
  vec4 toEye(vec3 p) { return viewMatrix * vec4(p.x, (p.y - uBase) * uExaggeration, p.z, 1.0); }
  vec4 toClip(vec4 eye) { return projectionMatrix * vec4(eye.xyz * (1.0 - uLift), 1.0); }
`;

/** 線：区切りごとに、画面の上で一定の太さの帯を描く。FLOW：水の流れの粒の尾（区切りごとに、濃さと太さが違い、端は丸めない） */
export const LINE_VERTEX = MARK + /* glsl */`
  in vec3 aFrom, aTo;         // x, 標高, z
  uniform float uWidth;
  #ifdef FLOW
    in vec2 aLook;            // 濃さ、太さ（uWidth の何倍か）
    out vec2 vLook;
  #endif
  out vec3 vPlace;            // 線に沿った位置・線からのずれ・線の長さ（px × w）
  out float vW;
  void main() {
    vec4 a = toEye(aFrom), b = toEye(aTo);
    if (a.z > -uNear && b.z > -uNear) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    if (a.z > -uNear) a = mix(a, b, (a.z + uNear) / (a.z - b.z));
    if (b.z > -uNear) b = mix(b, a, (b.z + uNear) / (b.z - a.z));
    vec4 from = toClip(a), to = toClip(b);
    vec2 along = (to.xy / to.w - from.xy / from.w) * uViewport * 0.5;
    float size = length(along), reach = uWidth * 0.5, over = reach;      // over：両端からはみ出させる長さ
    #ifdef FLOW
      vLook = vec2(aLook.x, reach * aLook.y);
      reach = vLook.y + 0.5;
      over = 0.0;
    #endif
    along = size > 1e-4 ? along / size : vec2(1.0, 0.0);
    bool start = position.x < 0.5;
    vec4 clip = start ? from : to;
    vec2 shift = along * (start ? -over : over) + vec2(-along.y, along.x) * position.y * reach;
    gl_Position = vec4(clip.xy + shift * 2.0 / uViewport * clip.w, clip.zw);
    vPlace = vec3(start ? -over : size + over, position.y * reach, size) * clip.w;
    vW = clip.w;
  }
`;
export const LINE_FRAGMENT = HEAD + /* glsl */`
  in vec3 vPlace;
  in float vW;
  out vec4 outColor;
  uniform vec3 uColor;
  uniform float uOpacity, uWidth;
  #ifdef FLOW
    in vec2 vLook;
  #endif
  void main() {
    vec3 p = vPlace / vW;
    #ifdef FLOW
      outColor = vec4(uColor, uOpacity * vLook.x * clamp(vLook.y + 0.5 - abs(p.y), 0.0, 1.0));
      return;
    #endif
    float over = max(max(-p.x, p.x - p.z), 0.0);    // 端からはみ出した長さ（丸い端にする）
    if (length(vec2(over, p.y)) > uWidth * 0.5) discard;
    outColor = vec4(uColor, uOpacity);
  }
`;

/** 点：縁（線）の付いた丸。uSize は、縁を含めた直径 */
export const POINT_VERTEX = MARK + /* glsl */`
  in vec3 aAt;
  uniform float uSize;
  out vec2 vPlace;
  void main() {
    vec4 eye = toEye(aAt);
    if (eye.z > -uNear) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
    vec4 clip = toClip(eye);
    vPlace = vec2(position.x * 2.0 - 1.0, position.y) * (uSize * 0.5 + 1.0);
    gl_Position = vec4(clip.xy + vPlace * 2.0 / uViewport * clip.w, clip.zw);
  }
`;
export const POINT_FRAGMENT = HEAD + /* glsl */`
  in vec2 vPlace;
  out vec4 outColor;
  uniform vec3 uColor, uFillColor;
  uniform float uOpacity, uFillOpacity, uSize, uWidth;
  uniform bool uPlus;         // 丸ではなく、＋ の形にする
  void main() {
    float inner = uSize * 0.5 - uWidth;
    vec2 q = abs(vPlace);
    float away = uPlus ? max(max(q.x, q.y) - inner, min(q.x, q.y) - inner * 0.24) : length(vPlace) - inner;      // 縁の内側の形から、どれだけ外にあるか px
    if (away > uWidth + 0.5) discard;
    float ring = uWidth > 0.0 ? smoothstep(-0.5, 0.5, away) : 0.0, alpha = mix(uFillOpacity, uOpacity, ring);
    if (alpha <= 0.0) discard;
    outColor = vec4(mix(uFillColor * uFillOpacity, uColor * uOpacity, ring) / alpha, alpha * (1.0 - smoothstep(uWidth - 0.5, uWidth + 0.5, away)));
  }
`;

/** 面の塗り：2D は平らな面、3D は地面を貫く柱の形（position.y は標高、aEnd は底 -1・上 1・2D では 0） */
export const FILL_VERTEX = HEAD + /* glsl */`
  in float aEnd;
  uniform float uBase, uExaggeration;
  uniform float uMargin;      // 地面から確実にはみ出させる長さ m
  void main() {
    gl_Position = projectionMatrix * viewMatrix * vec4(position.x, (position.y - uBase) * uExaggeration + aEnd * uMargin, position.z, 1.0);
  }
`;
export const FILL_FRAGMENT = HEAD + /* glsl */`
  out vec4 outColor;
  uniform vec3 uFillColor;
  uniform float uFillOpacity;
  void main() { outColor = vec4(uFillColor, uFillOpacity); }
`;

/** 画面全体を覆う面 */
export const SCREEN_VERTEX = /* glsl */`
  out vec2 vNdc;
  void main() {
    vNdc = position.xy;
    gl_Position = vec4(position.xy, 1.0, 1.0);
  }
`;
/** 背景：2D は白い紙、3D は空。uSky で 0→1 になめらかに変わる */
export const BACKDROP_FRAGMENT = HEAD + /* glsl */`
  in vec2 vNdc;
  out vec4 outColor;
  uniform vec3 uForward, uRight, uUp;   // カメラの向き（右・上は画角の広がり込み）
  uniform float uSky;
  void main() {
    float up = normalize(uForward + uRight * vNdc.x + uUp * vNdc.y).y;
    vec3 horizon = vec3(0.925, 0.945, 0.945);
    vec3 sky = up > 0.0 ? mix(horizon, vec3(0.55, 0.71, 0.84), sqrt(min(up * 1.4, 1.0)))
                        : mix(horizon, vec3(0.80, 0.83, 0.82), min(-up * 1.6, 1.0));
    outColor = vec4(mix(vec3(1.0), sky, uSky), 1.0);
  }
`;
