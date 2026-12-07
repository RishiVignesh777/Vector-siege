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
  splashRadius: number;
  splashRatio: number;
  slowAmount: number;
  slowDuration: number;
  projectileRadius: number;
  upgradeCosts: number[];
}

interface EnemySpec {
  id: string;
  hpMult: number;
  shieldMult: number;
  speedMult: number;
  radius?: number;
  slowImmune?: boolean;
  splitCount?: number;
  rewardGold: number;
}

interface AbilitySpec {
  id: string;
  label: string;
  hotkey: string;
  cooldown: number;
  duration: number;
  damage: number;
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
    MAX_UPGRADE_LEVEL: number;
    UPGRADE_DAMAGE_MULT: number;
    UPGRADE_RANGE_MULT: number;
    ENEMY_RADIUS: number;
    ENEMY_KILL_GOLD: number;
    ARMORED_UNLOCK_TIME: number;
    ARMORED_SPAWN_CHANCE: number;
    SHIELDED_UNLOCK_TIME: number;
    SHIELDED_SPAWN_CHANCE: number;
    FLYING_UNLOCK_TIME: number;
    FLYING_SPAWN_CHANCE: number;
    SPLITTING_UNLOCK_TIME: number;
    SPLITTING_SPAWN_CHANCE: number;
    SHIELD_REGEN_DELAY: number;
    SHIELD_REGEN_RATE: number;
    ENEMY_BASE_DAMAGE: number;
  };
  MAPS: Record<string, { id: string; label: string; subtitle: string; lanes: Array<{ waypoints: Array<{ x: number; y: number }> }> }>;
  TOWER_TYPES: {
    rapid: TowerSpec;
    frost: TowerSpec;
    splash: TowerSpec;
    heavy: TowerSpec;
  };
  ENEMY_TYPES: {
    standard: EnemySpec;
    armored: EnemySpec;
    shielded: EnemySpec;
    flying: EnemySpec;
    splitting: EnemySpec;
    splitter_copy: EnemySpec;
  };
  ABILITY_TYPES: {
    freeze: AbilitySpec;
    airstrike: AbilitySpec;
  };
  getMapSpec: (mapId: string) => { id: string; label: string; subtitle: string; lanes: Array<{ waypoints: Array<{ x: number; y: number }> }> };
  getMapPathLength: (mapId: string, laneIndex?: number) => number;
  getTowerSpec: (typeId: string) => TowerSpec;
  getTowerStats: (tower: any) => {
    damage: number;
    splashDamage: number;
    splashRadius: number;
    slowAmount: number;
    slowDuration: number;
    range: number;
    cooldown: number;
    projectileRadius: number;
  };
  getUpgradeCost: (tower: any) => number | null;
  formatTime: (seconds: number) => string;
  getDifficultyAt: (elapsed: number) => { hp: number; speed: number; spawnInterval: number };
  createInitialState: (mapId?: string, initialStatus?: string) => any;
  setSelectedTowerType: (state: any, typeId: string) => string;
  findTowerAt: (state: any, x: number, y: number) => any;
  upgradeTower: (state: any, towerId: number) => { upgraded: boolean; reason: string; tower: any };
  activateAbility: (state: any, abilityId: string) => { activated: boolean; reason: string; affected?: number };
  canPlaceTower: (state: any, x: number, y: number, typeId?: string) => { valid: boolean; reason: string };
  placeTower: (state: any, x: number, y: number, typeId?: string) => { placed: boolean; reason: string; tower: any };
  findNearestEnemyInRange: (tower: any, enemies: any[], range: number) => any;
  pickEnemyType: (elapsed: number, rng?: () => number) => string;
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

test('towers can be clicked via findTowerAt and upgraded up to 3 levels with escalating cost', () => {
  const state = engine.createInitialState();
  state.gold = 200;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  const placed = engine.placeTower(state, 300, openY, 'rapid');
  assert.equal(placed.placed, true);
  const tower = placed.tower;
  assert.equal(tower.level, 0);

  // Hit-testing finds tower near its center and returns null in empty space
  assert.equal(engine.findTowerAt(state, 305, openY - 4)?.id, tower.id);
  assert.equal(engine.findTowerAt(state, 400, openY), null);

  const c1 = engine.getUpgradeCost(tower)!;
  const c2 = engine.TOWER_TYPES.rapid.upgradeCosts[1];
  const c3 = engine.TOWER_TYPES.rapid.upgradeCosts[2];
  assert.ok(c1 < c2 && c2 < c3, 'Upgrade cost must strictly increase per level');

  const s0 = engine.getTowerStats(tower);
  assert.equal(engine.upgradeTower(state, tower.id).upgraded, true);
  assert.equal(tower.level, 1);
  const s1 = engine.getTowerStats(tower);
  assert.ok(s1.damage > s0.damage);
  assert.ok(s1.range > s0.range);

  assert.equal(engine.upgradeTower(state, tower.id).upgraded, true);
  assert.equal(tower.level, 2);
  const s2 = engine.getTowerStats(tower);
  assert.ok(s2.damage > s1.damage);
  assert.ok(s2.range > s1.range);

  assert.equal(engine.upgradeTower(state, tower.id).upgraded, true);
  assert.equal(tower.level, 3);
  const s3 = engine.getTowerStats(tower);
  assert.ok(s3.damage > s2.damage);
  assert.ok(s3.range > s2.range);

  // Level 4 is rejected (capped at 3)
  assert.equal(engine.getUpgradeCost(tower), null);
  const capped = engine.upgradeTower(state, tower.id);
  assert.equal(capped.upgraded, false);
  assert.equal(capped.reason, 'max_level');
  assert.equal(tower.level, 3);
});

test('upgraded tower uses increased range and damage in combat simulation', () => {
  const state = engine.createInitialState();
  state.gold = 200;
  state.spawnTimer = 999;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  const tower = engine.placeTower(state, 300, openY, 'rapid').tower;

  // Enemy just outside base range (165), inside upgraded Lv3 range (~232)
  const enemy = engine.spawnEnemy(state, () => 0);
  enemy.x = 300 + 185;
  enemy.y = openY;
  enemy.hp = 100;
  enemy.maxHp = 100;
  enemy.speed = 0;

  // At level 0, tower cannot target enemy at distance 185
  engine.stepSimulation(state, 0.05, () => 0);
  assert.equal(state.projectiles.length, 0);

  // Upgrade to level 3 -> range increases so enemy is now targeted and hit for upgraded damage
  engine.upgradeTower(state, tower.id);
  engine.upgradeTower(state, tower.id);
  engine.upgradeTower(state, tower.id);
  const upgradedStats = engine.getTowerStats(tower);

  for (let i = 0; i < 12; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.ok(enemy.hp <= 100 - upgradedStats.damage);
});

test('armored enemy unlocks at 60s, spawns less often, is tougher and slower, and grants more gold', () => {
  const unlock = engine.CONFIG.ARMORED_UNLOCK_TIME;
  assert.equal(unlock, 60);
  assert.ok(engine.CONFIG.ARMORED_SPAWN_CHANCE < 0.5, 'Armored must spawn less often than standard');

  // Before threshold, always standard regardless of rng
  assert.equal(engine.pickEnemyType(0, () => 0), 'standard');
  assert.equal(engine.pickEnemyType(59.9, () => 0), 'standard');

  // After threshold, picks armored when rng < chance and standard otherwise
  assert.equal(engine.pickEnemyType(60, () => 0.1), 'armored');
  assert.equal(engine.pickEnemyType(60, () => 0.5), 'standard');

  const state = engine.createInitialState();
  state.elapsed = 60;
  state.spawnTimer = 999;

  const armored = engine.spawnEnemy(state, () => 0.05);
  const standard = engine.spawnEnemy(state, () => 0.6);

  assert.equal(armored.type, 'armored');
  assert.equal(standard.type, 'standard');
  assert.ok(armored.hp > standard.hp, 'Armored must have higher HP');
  assert.ok(armored.speed < standard.speed, 'Armored must move slower');
  assert.ok(armored.rewardGold > standard.rewardGold, 'Armored must yield more gold');

  // Killing an armored enemy awards armored rewardGold
  state.enemies = [armored];
  armored.x = 300;
  armored.hp = 10;
  armored.speed = 0;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  engine.placeTower(state, 300, openY, 'heavy');
  const goldBeforeKill = state.gold;

  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0.6);
  }
  assert.equal(state.gold, goldBeforeKill + armored.rewardGold);
});

test('Splash tower is mid-cost, lower single-target than Heavy, and damages clustered enemies within radius', () => {
  const rapid = engine.TOWER_TYPES.rapid;
  const splash = engine.TOWER_TYPES.splash;
  const heavy = engine.TOWER_TYPES.heavy;

  assert.ok(splash.cost > rapid.cost && splash.cost < heavy.cost, 'Splash must be mid-cost');
  assert.ok(splash.damage > rapid.damage && splash.damage < heavy.damage, 'Splash primary damage < Heavy');
  assert.ok(splash.cooldown > rapid.cooldown && splash.cooldown < heavy.cooldown, 'Splash cooldown between Rapid and Heavy');
  assert.ok(splash.splashRadius > 0 && splash.splashRadius < 100);

  const state = engine.createInitialState();
  state.spawnTimer = 999;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;

  assert.equal(engine.setSelectedTowerType(state, 'splash'), 'splash');
  // Lane placement still rejected identically
  assert.equal(engine.placeTower(state, 300, engine.CONFIG.LANE_CENTERS[0]).reason, 'lane');

  const placed = engine.placeTower(state, 300, openY);
  assert.equal(placed.placed, true);
  assert.equal(placed.tower.type, 'splash');
  assert.equal(state.gold, 50 - splash.cost);

  // Cluster of enemies in lane 0: primary nearest tower, clustered nearby, and one outside splash radius
  const primary = engine.spawnEnemy(state, () => 0);
  primary.x = 300;
  primary.hp = 100;
  primary.maxHp = 100;
  primary.speed = 0;

  const clustered = engine.spawnEnemy(state, () => 0);
  clustered.x = 300 + 30;
  clustered.hp = 100;
  clustered.maxHp = 100;
  clustered.speed = 0;

  const outside = engine.spawnEnemy(state, () => 0);
  outside.x = 300 + splash.splashRadius + 20;
  outside.hp = 100;
  outside.maxHp = 100;
  outside.speed = 0;

  // Step until first Splash projectile impacts (cooldown starts at 0)
  for (let i = 0; i < 12; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }

  const stats = engine.getTowerStats(placed.tower);
  assert.equal(primary.hp, 100 - stats.damage, 'Primary enemy takes full damage');
  assert.equal(clustered.hp, 100 - stats.splashDamage, 'Clustered enemy within radius takes splash damage');
  assert.ok(stats.splashDamage > 0 && stats.splashDamage < stats.damage, 'Splash damage is smaller than primary');
  assert.equal(outside.hp, 100, 'Enemy outside splash radius takes no damage');
});

test('Frost tower applies capped ~40% slow that refreshes on hit, expires, and shares placement rules', () => {
  const frost = engine.TOWER_TYPES.frost;
  assert.ok(frost.damage <= 5, 'Frost should deal little to no direct damage');
  assert.equal(frost.slowAmount, 0.4);
  assert.ok(frost.slowDuration >= 2 && frost.slowDuration <= 5);

  const state = engine.createInitialState();
  state.gold = 200;
  state.spawnTimer = 999;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;

  assert.equal(engine.setSelectedTowerType(state, 'frost'), 'frost');
  assert.equal(engine.placeTower(state, 300, engine.CONFIG.LANE_CENTERS[0]).reason, 'lane');

  // Place two Frost towers near each other to verify slow doesn't stack beyond cap
  const f1 = engine.placeTower(state, 300, openY);
  const f2 = engine.placeTower(state, 350, openY);
  assert.equal(f1.placed, true);
  assert.equal(f2.placed, true);
  assert.equal(f1.tower.type, 'frost');

  // Spawn an armored-HP dummy enemy on lane 0 with base speed 100
  const enemy = engine.spawnEnemy(state, () => 0);
  enemy.x = 280;
  enemy.hp = 500;
  enemy.maxHp = 500;
  enemy.speed = 100;

  // Step until both Frost projectiles hit
  for (let i = 0; i < 12; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }

  assert.equal(enemy.slowAmount, 0.4, 'Slow must cap at 40% even with multiple Frost hits');
  assert.ok(enemy.slowTimer > 2.0, 'Slow timer should be active');

  // Measure distance traveled over 0.5s while slowed (remove Frost towers first to avoid re-hitting)
  state.towers = [];
  const xStart = enemy.x;
  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  const slowedDist = enemy.x - xStart;
  // 100 * (1 - 0.4) * 0.5 = 30px
  assert.ok(Math.abs(slowedDist - 30) < 0.01, `Expected 30px traveled while 40% slowed, got ${slowedDist}`);

  // Place a Frost tower back and hit enemy again after timer partially decays -> timer refreshes
  engine.placeTower(state, enemy.x + 20, openY, 'frost');
  const timerBeforeRefresh = enemy.slowTimer;
  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.ok(enemy.slowTimer > timerBeforeRefresh, 'Repeat Frost hit must refresh slow duration');

  // Remove towers and let slow expire completely -> speed returns to 100%
  state.towers = [];
  for (let i = 0; i < 70; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.equal(enemy.slowTimer, 0);
  assert.equal(enemy.slowAmount, 0);
  const xFullStart = enemy.x;
  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  const fullDist = enemy.x - xFullStart;
  assert.ok(Math.abs(fullDist - 50) < 0.01, `Expected 50px traveled after slow expired, got ${fullDist}`);
});

test('Freeze ability stops all enemies in place, has longer cooldown, costs 0 gold, and resumes after duration', () => {
  const freezeSpec = engine.ABILITY_TYPES.freeze;
  const airstrikeSpec = engine.ABILITY_TYPES.airstrike;
  assert.ok(freezeSpec.cooldown > airstrikeSpec.cooldown, 'Freeze must have a longer cooldown than Airstrike');
  assert.ok(freezeSpec.duration >= 2 && freezeSpec.duration <= 6);

  const state = engine.createInitialState();
  state.spawnTimer = 999;

  const e1 = engine.spawnEnemy(state, () => 0);
  e1.x = 200;
  e1.speed = 80;
  const e2 = engine.spawnEnemy(state, () => 0.7);
  e2.x = 400;
  e2.speed = 60;

  const goldBefore = state.gold;
  const res = engine.activateAbility(state, 'freeze');
  assert.equal(res.activated, true);
  assert.equal(res.affected, 2);
  assert.equal(state.gold, goldBefore, 'Freeze must cost 0 gold');
  assert.equal(state.abilityCooldowns.freeze, freezeSpec.cooldown);
  assert.equal(state.abilityCooldowns.airstrike, 0, 'Cooldowns must be independent');

  // Cannot reactivate while on cooldown
  const blocked = engine.activateAbility(state, 'freeze');
  assert.equal(blocked.activated, false);
  assert.equal(blocked.reason, 'cooldown');

  // Step 2.0 seconds -> enemies must stay completely stopped in place
  for (let i = 0; i < 40; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.equal(e1.x, 200);
  assert.equal(e2.x, 400);
  assert.ok(Math.abs(state.abilityCooldowns.freeze - (freezeSpec.cooldown - 2.0)) < 0.01);

  // Step past freeze duration (another 2.5s) -> enemies resume moving
  for (let i = 0; i < 50; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.ok(e1.x > 200, 'Enemy 1 must resume moving after Freeze expires');
  assert.ok(e2.x > 400, 'Enemy 2 must resume moving after Freeze expires');
});

test('Airstrike damages all enemies on field, awards kill gold, has independent cooldown, and respects gameover', () => {
  const airstrikeSpec = engine.ABILITY_TYPES.airstrike;
  const state = engine.createInitialState();
  state.spawnTimer = 999;

  const weak = engine.spawnEnemy(state, () => 0);
  weak.x = 150;
  weak.hp = 40;
  weak.maxHp = 40;

  const tank = engine.spawnEnemy(state, () => 0.5);
  tank.x = 500;
  tank.hp = 150;
  tank.maxHp = 150;

  const goldBefore = state.gold;
  const res = engine.activateAbility(state, 'airstrike');
  assert.equal(res.activated, true);
  assert.equal(res.affected, 2);
  assert.equal(state.abilityCooldowns.airstrike, airstrikeSpec.cooldown);
  assert.equal(state.abilityCooldowns.freeze, 0);

  // Weak enemy killed -> removed and kill gold awarded; tank survives with reduced HP
  assert.equal(state.enemies.length, 1);
  assert.equal(state.enemies[0].id, tank.id);
  assert.equal(tank.hp, 150 - airstrikeSpec.damage);
  assert.equal(state.gold, goldBefore + weak.rewardGold);

  // Cooldown ticks down to 0 so Airstrike can fire again
  for (let i = 0; i < Math.ceil(airstrikeSpec.cooldown / 0.05) + 1; i++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  assert.equal(state.abilityCooldowns.airstrike, 0);
  assert.equal(engine.activateAbility(state, 'airstrike').activated, true);

  // Once gameover, abilities cannot be activated
  state.status = 'gameover';
  assert.equal(engine.activateAbility(state, 'freeze').activated, false);
});

test('Shielded enemy unlocks at 90s, absorbs damage with shield first, and slowly regenerates after delay', () => {
  const unlock = engine.CONFIG.SHIELDED_UNLOCK_TIME;
  assert.equal(unlock, 90);
  assert.ok(engine.CONFIG.SHIELDED_SPAWN_CHANCE > 0 && engine.CONFIG.SHIELDED_SPAWN_CHANCE < 0.5);

  // Before 90s, never picks shielded
  assert.equal(engine.pickEnemyType(0, () => 0.3), 'standard');
  assert.equal(engine.pickEnemyType(89.9, () => 0.3), 'standard');
  assert.equal(engine.pickEnemyType(89.9, () => 0.1), 'armored');

  // At/after 90s, picks shielded in [ARMORED_SPAWN_CHANCE, ARMORED + SHIELDED)
  assert.equal(engine.pickEnemyType(90, () => 0.1), 'armored');
  assert.equal(engine.pickEnemyType(90, () => 0.3), 'shielded');
  assert.equal(engine.pickEnemyType(90, () => 0.8), 'standard');

  const state = engine.createInitialState();
  state.elapsed = 90;
  state.spawnTimer = 999;

  const shielded = engine.spawnEnemy(state, () => 0.3);
  assert.equal(shielded.type, 'shielded');
  assert.ok(shielded.maxShield > 0 && shielded.shield === shielded.maxShield);
  shielded.x = 200;
  shielded.speed = 0;

  // Set predictable shield and HP pools to verify absorption and overflow
  shielded.maxHp = 200;
  shielded.hp = 200;
  shielded.maxShield = 100;
  shielded.shield = 100;

  // Hit for 65 via Airstrike -> shield absorbs all 65, normal HP stays untouched at 200
  engine.activateAbility(state, 'airstrike');
  assert.equal(shielded.shield, 35);
  assert.equal(shielded.hp, 200, 'Normal HP must remain untouched while shield absorbs hit');
  assert.equal(shielded.timeSinceHit, 0);

  // Step 1.0s (below SHIELD_REGEN_DELAY of 2.5s) -> shield must NOT regenerate yet
  for (let i = 0; i < 20; i++) {
    engine.stepSimulation(state, 0.05, () => 0.8);
  }
  assert.equal(shielded.shield, 35);

  // Step another 2.5s (past delay -> 1.0s of active regen) -> shield regenerates slowly
  for (let i = 0; i < 50; i++) {
    engine.stepSimulation(state, 0.05, () => 0.8);
  }
  assert.ok(shielded.shield > 35 && shielded.shield < 100, 'Shield should slowly regenerate after no-hit delay');

  // Place a Heavy tower (100 dmg) to break remaining shield and overflow remaining damage to HP
  shielded.shield = 40;
  shielded.hp = 200;
  shielded.timeSinceHit = 0;
  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  engine.placeTower(state, 200, openY, 'heavy');
  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0.8);
  }
  assert.equal(shielded.shield, 0);
  assert.equal(shielded.hp, 140, 'Remaining damage after shield breaks must apply to regular HP');
});

test('Flying enemy unlocks after threshold, moves faster with lower HP, and is immune to Frost slow', () => {
  const unlock = engine.CONFIG.FLYING_UNLOCK_TIME;
  assert.equal(unlock, 120);
  assert.ok(engine.CONFIG.FLYING_SPAWN_CHANCE > 0 && engine.CONFIG.FLYING_SPAWN_CHANCE < 0.5);

  // Before threshold, never picks flying
  assert.equal(engine.pickEnemyType(0, () => 0.5), 'standard');
  assert.equal(engine.pickEnemyType(119.9, () => 0.5), 'standard');

  // At/after threshold, picks flying in [ARMORED + SHIELDED, ARMORED + SHIELDED + FLYING)
  assert.equal(engine.pickEnemyType(120, () => 0.5), 'flying');
  assert.equal(engine.pickEnemyType(120, () => 0.8), 'standard');

  const state = engine.createInitialState();
  state.elapsed = 120;
  state.spawnTimer = 999;

  const flying = engine.spawnEnemy(state, () => 0.5);
  const standard = engine.spawnEnemy(state, () => 0.8);

  assert.equal(flying.type, 'flying');
  assert.equal(flying.slowImmune, true);
  assert.ok(flying.speed > standard.speed, 'Flying must move faster than base enemy');
  assert.ok(flying.hp < standard.hp, 'Flying must have lower HP than base enemy');

  // Place a Frost tower right along lane 0/1 gap and let Frost hit Flying enemy repeatedly
  state.enemies = [flying];
  flying.x = 200;
  flying.y = engine.CONFIG.LANE_CENTERS[0];
  flying.hp = 500;
  flying.maxHp = 500;
  flying.speed = 100;

  const openY = (engine.CONFIG.LANE_CENTERS[0] + engine.CONFIG.LANE_CENTERS[1]) / 2;
  engine.placeTower(state, 260, openY, 'frost');

  const xStart = flying.x;
  for (let i = 0; i < 16; i++) {
    engine.stepSimulation(state, 0.05, () => 0.8);
  }
  const elapsed = 16 * 0.05; // 0.8s
  assert.equal(flying.slowTimer, 0, 'Flying enemy must remain immune to Frost slow');
  assert.equal(flying.slowAmount, 0);
  assert.ok(flying.hp < 500, 'Frost tower still deals its small direct hit damage');
  assert.ok(
    Math.abs((flying.x - xStart) - flying.speed * elapsed) < 0.01,
    'Flying enemy must continue gliding at full un-slowed speed'
  );
});

test('Splitting enemy unlocks at 150s, spawns 2 smaller weaker same-speed non-splitting copies on death, with reduced copy gold', () => {
  const unlock = engine.CONFIG.SPLITTING_UNLOCK_TIME;
  assert.equal(unlock, 150);
  assert.ok(engine.CONFIG.SPLITTING_SPAWN_CHANCE > 0 && engine.CONFIG.SPLITTING_SPAWN_CHANCE < 0.5);

  // Before 150s, rng=0.70 must still pick standard
  assert.equal(engine.pickEnemyType(0, () => 0.70), 'standard');
  assert.equal(engine.pickEnemyType(149.9, () => 0.70), 'standard');

  // At/after 150s, rng=0.70 picks splitting while rng=0.90 still picks standard
  assert.equal(engine.pickEnemyType(150, () => 0.70), 'splitting');
  assert.equal(engine.pickEnemyType(150, () => 0.90), 'standard');

  const state = engine.createInitialState();
  state.elapsed = 150;
  state.spawnTimer = 999;

  const splitter = engine.spawnEnemy(state, () => 0.70);
  assert.equal(splitter.type, 'splitting');
  assert.equal(splitter.splitCount, 2);
  splitter.x = 320;
  splitter.y = engine.CONFIG.LANE_CENTERS[0];
  splitter.hp = 50;
  splitter.maxHp = 200;

  const parentSpeed = splitter.speed;
  const parentRadius = splitter.radius;
  const goldBeforeParentKill = state.gold;

  // Kill splitting host via Airstrike (65 dmg > 50 hp) -> spawns 2 mini-copies at death position, undamaged by same Airstrike
  const strike = engine.activateAbility(state, 'airstrike');
  assert.equal(strike.activated, true);
  assert.equal(state.gold, goldBeforeParentKill + splitter.rewardGold);
  assert.equal(state.enemies.length, 2, 'Killing splitting enemy must spawn exactly 2 mini copies');

  const [copyA, copyB] = state.enemies;
  for (const copy of [copyA, copyB]) {
    assert.equal(copy.type, 'splitter_copy');
    assert.equal(copy.splitCount, 0, 'Mini copies must not split again');
    assert.ok(copy.radius < parentRadius, 'Mini copies must be smaller than parent');
    assert.ok(copy.maxHp < splitter.maxHp, 'Mini copies must have lower HP than parent');
    assert.equal(copy.hp, copy.maxHp, 'Mini copies must spawn undamaged by the lethal hit');
    assert.equal(copy.speed, parentSpeed, 'Mini copies must preserve parent movement speed');
    assert.equal(copy.lane, splitter.lane, 'Mini copies must remain on parent lane');
    assert.ok(Math.abs(copy.x - splitter.x) <= 10, 'Mini copies spawn at parent death X');
    assert.ok(
      copy.rewardGold < engine.ENEMY_TYPES.standard.rewardGold,
      'Mini copies must reward less gold than a normal kill'
    );
  }

  // Step 0.5s with no towers -> mini copies advance at parent speed toward the base
  const startX = copyA.x;
  for (let i = 0; i < 10; i++) {
    engine.stepSimulation(state, 0.05, () => 0.9);
  }
  assert.ok(
    Math.abs((copyA.x - startX) - parentSpeed * 0.5) < 0.05,
    'Mini copies must move toward the base at parent speed'
  );

  // Kill both mini copies -> they do NOT split again, and award reduced gold each
  copyA.hp = 30;
  copyB.hp = 30;
  const goldBeforeCopyKills = state.gold;
  state.abilityCooldowns.airstrike = 0;
  engine.activateAbility(state, 'airstrike');

  assert.equal(state.enemies.length, 0, 'Mini copies must NOT split into more enemies on death');
  assert.equal(
    state.gold,
    goldBeforeCopyKills + engine.ENEMY_TYPES.splitter_copy.rewardGold * 2,
    'Killing 2 mini copies awards reduced copy gold each'
  );
});

test('pre-run title state pauses simulation and placement until map run begins', () => {
  const titleState = engine.createInitialState('map1', 'title');
  assert.equal(titleState.status, 'title');
  assert.equal(titleState.mapId, 'map1');

  engine.stepSimulation(titleState, 0.05, () => 0);
  assert.equal(titleState.elapsed, 0);
  assert.equal(titleState.enemies.length, 0);
  assert.equal(engine.placeTower(titleState, 300, 200).reason, 'ended');
});

test('Map 2 lanes converge at midpoint chokepoint so one tower covers all 3 lanes and blocks lane diagonals', () => {
  const map2 = engine.getMapSpec('map2');
  assert.equal(map2.lanes.length, 3);

  const state = engine.createInitialState('map2', 'playing');
  state.spawnTimer = 999;

  // Placing directly on diagonal transition or central chokepoint must fail
  assert.equal(engine.canPlaceTower(state, 327, 189).reason, 'lane');
  assert.equal(engine.canPlaceTower(state, 470, 270).reason, 'lane');

  // Placing above the central chokepoint succeeds and puts all 3 lanes in range at the midpoint
  const placed = engine.placeTower(state, 470, 170, 'rapid');
  assert.equal(placed.placed, true);

  // Spawn one enemy on each of the 3 lanes and advance them into the midpoint chokepoint
  for (let laneIdx = 0; laneIdx < 3; laneIdx++) {
    const enemy = engine.spawnEnemy(state, () => laneIdx / 3 + 0.05);
    assert.equal(enemy.lane, laneIdx);
  }
  assert.equal(state.enemies.length, 3);

  // Move enemies forward until they reach x ~ 470 without towers firing first (remove tower temporarily)
  const tower = state.towers.pop();
  for (let step = 0; step < 180; step++) {
    engine.stepSimulation(state, 0.05, () => 0);
  }
  state.towers.push(tower);

  // All 3 lanes should converge near (470, 270), well within tower range (165) of (470, 170)
  for (const e of state.enemies) {
    const dist = Math.hypot(e.x - tower.x, e.y - tower.y);
    assert.ok(dist <= engine.CONFIG.TOWER_RANGE, `Expected lane ${e.lane} enemy inside chokepoint tower range, got ${dist}`);
  }
});

test('Map 3 single winding lane is much longer than Map 1, turns corners cleanly, and blocks vertical legs', () => {
  const len1 = engine.getMapPathLength('map1', 0);
  const len3 = engine.getMapPathLength('map3', 0);
  assert.ok(len3 > len1 * 1.7, `Map 3 path (${len3}) must be much longer than Map 1 (${len1})`);

  const map3 = engine.getMapSpec('map3');
  assert.equal(map3.lanes.length, 1);

  const state = engine.createInitialState('map3', 'playing');
  state.spawnTimer = 999;

  // Placing on the vertical downward segment at x=240, y=270 must fail as 'lane'
  assert.equal(engine.canPlaceTower(state, 240, 270).reason, 'lane');
  // Placing inside the buildable central peninsula between x=240 and x=510 must succeed
  assert.equal(engine.placeTower(state, 375, 220, 'rapid').placed, true);

  // Spawn an enemy on Map 3 and verify it turns downward onto segment 2 (x=240, y>108)
  const enemy = engine.spawnEnemy(state, () => 0.1);
  assert.equal(enemy.lane, 0);
  enemy.speed = 200;

  // After 2.0s at 200 px/s -> 400px traveled along (0,108)->(240,108)->(240,432), so x=240 and y around 256
  state.towers = [];
  for (let i = 0; i < 40; i++) {
    engine.stepSimulation(state, 0.05, () => 0.1);
  }
  assert.ok(Math.abs(enemy.x - 240) < 1, `Expected enemy turning down vertical leg at x=240, got x=${enemy.x}`);
  assert.ok(enemy.y > 200 && enemy.y < 320, `Expected enemy moving downward along vertical leg, got y=${enemy.y}`);
  assert.equal(state.baseHp, 100, 'Enemy still far from base on long winding path');
});

