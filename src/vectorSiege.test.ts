import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

interface TowerSpec {
  id: string;
  label: string;
  cost: number;
  cooldown: number;
  damage: number;
  projectileRadius: number;
}

interface Engine {
  CONFIG: {
    WIDTH: number;
    HEIGHT: number;
    LANE_CENTERS: number[];
    LANE_HEIGHT: number;
    BASE_X: number;
    INITIAL_GOLD: number;
    INITIAL_BASE_HP: number;
    TOWER_COST: number;
    TOWER_RADIUS: number;
    TOWER_RANGE: number;
    TOWER_DAMAGE: number;
    ENEMY_RADIUS: number;
    ENEMY_KILL_GOLD: number;
    ENEMY_BASE_DAMAGE: number;
  };
  TOWER_TYPES: {
    rapid: TowerSpec;
    heavy: TowerSpec;
  };
  getTowerSpec: (typeId: string) => TowerSpec;
  formatTime: (seconds: number) => string;
  getDifficultyAt: (elapsed: number) => { hp: number; speed: number; spawnInterval: number };
  createInitialState: () => any;
  setSelectedTowerType: (state: any, typeId: string) => string;
  canPlaceTower: (state: any, x: number, y: number, typeId?: string) => { valid: boolean; reason: string };
  placeTower: (state: any, x: number, y: number, typeId?: string) => { placed: boolean; reason: string; tower: any };
  findNearestEnemyInRange: (tower: any, enemies: any[], range: number) => any;
  spawnEnemy: (state: any, rng?: () => number) => any;
  stepSimulation: (state: any, dt: number, rng?: () => number) => void;
}

function loadEngineFromHtml(): Engine {
  const htmlPath = path.resolve(process.cwd(), 'index.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const match = html.match(/<script>([\s\S]*?)<\/script>/);
  assert.ok(match, 'Expected inline <script> in index.html');

  const sandbox: Record<string, any> = {
    Math,
    Object,
    String,
    Number,
    Array,
    globalThis: {},
    module: { exports: {} },
  };
  sandbox.exports = sandbox.module.exports;
  vm.createContext(sandbox);
  vm.runInContext(match[1], sandbox);

  const engine = sandbox.module.exports as Engine;
  assert.ok(engine && typeof engine.createInitialState === 'function', 'Engine failed to export');
  return engine;
}

const engine = loadEngineFromHtml();

test('initial state matches Vector Siege v1 spec', () => {
  const state = engine.createInitialState();
  assert.equal(state.status, 'playing');
  assert.equal(state.gold, 50);
  assert.equal(state.baseHp, 100);
  assert.equal(state.elapsed, 0);
  assert.equal(state.selectedTowerType, 'rapid');
  assert.equal(engine.CONFIG.LANE_CENTERS.length, 3);
  assert.equal(engine.TOWER_TYPES.rapid.cost, 10);
});

test('formatTime renders MM:SS cleanly', () => {
  assert.equal(engine.formatTime(0), '00:00');
  assert.equal(engine.formatTime(9.8), '00:09');
  assert.equal(engine.formatTime(65), '01:05');
  assert.equal(engine.formatTime(605), '10:05');
});

test('tower placement enforces open space, lane exclusion, no overlap, and gold cost', () => {
  const state = engine.createInitialState();

  // Clicking directly on lane 1 center must fail
  const onLane = engine.placeTower(state, 300, engine.CONFIG.LANE_CENTERS[1]);
  assert.equal(onLane.placed, false);
  assert.equal(onLane.reason, 'lane');
  assert.equal(state.gold, 50);

  // Clicking on base area must fail
  const onBase = engine.placeTower(state, engine.CONFIG.BASE_X - 5, 64);
  assert.equal(onBase.placed, false);
  assert.equal(onBase.reason, 'bounds');

  // Clicking open space between lane 0 and lane 1 succeeds and deducts 10 gold
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  const first = engine.placeTower(state, 300, openY);
  assert.equal(first.placed, true);
  assert.equal(state.gold, 40);
  assert.equal(state.towers.length, 1);

  // Overlapping existing tower must fail
  const overlap = engine.placeTower(state, 310, openY);
  assert.equal(overlap.placed, false);
  assert.equal(overlap.reason, 'overlap');
  assert.equal(state.gold, 40);

  // Place 4 more non-overlapping towers until gold runs out
  assert.equal(engine.placeTower(state, 360, openY).placed, true);
  assert.equal(engine.placeTower(state, 420, openY).placed, true);
  assert.equal(engine.placeTower(state, 480, openY).placed, true);
  assert.equal(engine.placeTower(state, 540, openY).placed, true);
  assert.equal(state.gold, 0);

  // Insufficient gold rejects placement
  const broke = engine.placeTower(state, 600, openY);
  assert.equal(broke.placed, false);
  assert.equal(broke.reason, 'gold');
});

test('difficulty ramps continuously over survival time without discrete tiers', () => {
  const d0 = engine.getDifficultyAt(0);
  const d30 = engine.getDifficultyAt(30);
  const d60 = engine.getDifficultyAt(60);
  const d120 = engine.getDifficultyAt(120);

  assert.ok(d30.hp > d0.hp);
  assert.ok(d60.hp > d30.hp);
  assert.ok(d120.hp > d60.hp);

  assert.ok(d30.speed > d0.speed);
  assert.ok(d60.speed > d30.speed);
  assert.ok(d120.speed > d60.speed);

  assert.ok(d30.spawnInterval < d0.spawnInterval);
  assert.ok(d60.spawnInterval < d30.spawnInterval);
  assert.ok(d120.spawnInterval < d60.spawnInterval);
});

test('tower targets nearest enemy in range, kills it, and awards gold with no passive income', () => {
  const state = engine.createInitialState();
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  engine.placeTower(state, 300, openY);
  assert.equal(state.gold, 40);

  // Step without enemies for 2 seconds -> no passive income (disable spawning by pushing spawnTimer)
  state.spawnTimer = 999;
  for (let i = 0; i < 40; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.equal(state.gold, 40);

  // Place two enemies on lane 0: one far (x=180), one near (x=290)
  const farEnemy = engine.spawnEnemy(state, () => 0);
  farEnemy.x = 180;
  const nearEnemy = engine.spawnEnemy(state, () => 0);
  nearEnemy.x = 290;

  const nearest = engine.findNearestEnemyInRange(
    state.towers[0],
    state.enemies,
    engine.CONFIG.TOWER_RANGE
  );
  assert.equal(nearest.id, nearEnemy.id);

  // Simulate combat until nearEnemy is killed
  for (let i = 0; i < 60; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.ok(state.gold > 40, 'Expected gold to increase from enemy kill');
});

test('enemies reaching base deal damage, are removed, and trigger gameover at 0 HP', () => {
  const state = engine.createInitialState();
  state.spawnTimer = 999;

  // Spawn 10 enemies near the base
  for (let i = 0; i < 10; i++) {
    const enemy = engine.spawnEnemy(state, () => i / 10);
    enemy.x = engine.CONFIG.BASE_X - engine.CONFIG.ENEMY_RADIUS - 1;
  }

  engine.stepSimulation(state, 0.05, () => 0);

  assert.equal(state.baseHp, 0);
  assert.equal(state.enemies.length, 0);
  assert.equal(state.status, 'gameover');

  // Further simulation steps do not mutate elapsed time once gameover
  const frozenElapsed = state.elapsed;
  engine.stepSimulation(state, 0.05, () => 0);
  assert.equal(state.elapsed, frozenElapsed);
});

test('Rapid and Heavy tower types differ in cost, fire rate, and damage while sharing placement rules', () => {
  const rapid = engine.TOWER_TYPES.rapid;
  const heavy = engine.TOWER_TYPES.heavy;

  assert.ok(heavy.cost > rapid.cost, 'Heavy must cost more than Rapid');
  assert.ok(heavy.cooldown > rapid.cooldown, 'Heavy must fire slower (longer cooldown) than Rapid');
  assert.ok(heavy.damage > rapid.damage, 'Heavy must deal more damage per hit than Rapid');

  const state = engine.createInitialState();
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;

  // Switch selection to Heavy
  assert.equal(engine.setSelectedTowerType(state, 'heavy'), 'heavy');
  assert.equal(engine.placeTower(state, 300, engine.CONFIG.LANE_CENTERS[0]).placed, false);
  const firstHeavy = engine.placeTower(state, 300, openY);
  assert.equal(firstHeavy.placed, true);
  assert.equal(firstHeavy.tower.type, 'heavy');
  assert.equal(state.gold, 50 - heavy.cost);

  // Overlapping Heavy tower is rejected identically
  assert.equal(engine.placeTower(state, 310, openY).reason, 'overlap');

  // Place second Heavy tower (gold drops to 0)
  assert.equal(engine.placeTower(state, 360, openY).placed, true);
  assert.equal(state.gold, 0);

  // Switch back to Rapid; still cannot place at 0 gold
  engine.setSelectedTowerType(state, 'rapid');
  assert.equal(engine.placeTower(state, 420, openY).reason, 'gold');
});

test('Heavy tower deals high single-hit damage with slower cooldown while Rapid fires faster', () => {
  const state = engine.createInitialState();
  state.spawnTimer = 999;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;

  engine.setSelectedTowerType(state, 'heavy');
  engine.placeTower(state, 300, openY);
  engine.setSelectedTowerType(state, 'rapid');
  engine.placeTower(state, 500, openY);

  const enemyA = engine.spawnEnemy(state, () => 0);
  enemyA.x = 300;
  enemyA.hp = 200;
  enemyA.maxHp = 200;
  enemyA.speed = 0;

  const enemyB = engine.spawnEnemy(state, () => 0);
  enemyB.x = 500;
  enemyB.hp = 200;
  enemyB.maxHp = 200;
  enemyB.speed = 0;

  // Step 1.0s: Rapid (0.40s cd) fires multiple times (t=0, 0.4, 0.8), Heavy (1.15s cd) fires once (t=0)
  for (let i = 0; i < 20; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }

  assert.equal(enemyA.hp, 200 - engine.TOWER_TYPES.heavy.damage);
  assert.ok(enemyB.hp <= 200 - engine.TOWER_TYPES.rapid.damage * 2);
});
