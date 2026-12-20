import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { createAppServer, MIME_TYPES } = require('../server/index.js');
const {
  RoomManager,
  DEFAULT_PLACE_TIMEOUT_MS,
  CHAT_STICKERS
} = require('../server/roomManager.js');
const Rules = require('../shared/rules.js');

const PLANES_P1 = [
  { row: 0, col: 2, dir: 'UP' },
  { row: 0, col: 7, dir: 'UP' },
  { row: 9, col: 4, dir: 'DOWN' }
];

const PLANES_P2 = [
  { row: 2, col: 0, dir: 'LEFT' },
  { row: 7, col: 0, dir: 'LEFT' },
  { row: 4, col: 9, dir: 'RIGHT' }
];

// Sanity check test fixtures with shared rules
assert.equal(Rules.validatePlacement(PLANES_P1).valid, true);
assert.equal(Rules.validatePlacement(PLANES_P2).valid, true);

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class TestWsClient {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.queue = [];
    this.history = [];
    this.waiters = [];
    this.closed = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;

      const onOpen = () => {
        ws.removeEventListener('error', onError);
        resolve(this);
      };
      const onError = (err) => {
        ws.removeEventListener('open', onOpen);
        reject(err instanceof Error ? err : new Error('WebSocket connection error'));
      };
      ws.addEventListener('open', onOpen, { once: true });
      ws.addEventListener('error', onError, { once: true });

      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        this.history.push(msg);

        for (let i = 0; i < this.waiters.length; i += 1) {
          const waiter = this.waiters[i];
          if (waiter.predicate(msg)) {
            this.waiters.splice(i, 1);
            clearTimeout(waiter.timer);
            waiter.resolve(msg);
            return;
          }
        }
        this.queue.push(msg);
      });

      ws.addEventListener('close', () => {
        this.closed = true;
      });
    });
  }

  send(type, payload = {}) {
    this.ws.send(JSON.stringify({ type, payload }));
  }

  waitFor(typeOrPredicate, timeoutMs = 3000) {
    const predicate = typeof typeOrPredicate === 'string'
      ? (m) => m.type === typeOrPredicate
      : typeOrPredicate;

    const queuedIdx = this.queue.findIndex(predicate);
    if (queuedIdx !== -1) {
      const [found] = this.queue.splice(queuedIdx, 1);
      return Promise.resolve(found);
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx !== -1) {
          this.waiters.splice(idx, 1);
        }
        const label = typeof typeOrPredicate === 'string' ? typeOrPredicate : 'predicate';
        reject(new Error(`Timeout waiting for WS message (${label}); queued=${JSON.stringify(this.queue.map((m) => m.type))}`));
      }, timeoutMs);

      this.waiters.push({ predicate, resolve, reject, timer });
    });
  }

  drainQueue() {
    const items = this.queue.slice();
    this.queue.length = 0;
    return items;
  }

  close() {
    if (!this.ws || this.closed) {
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      this.ws.addEventListener('close', () => resolve(), { once: true });
      this.ws.close();
      setTimeout(resolve, 300).unref();
    });
  }
}

function assertNoEnemyPlaneLeak(msg, enemyPlanes, label, ownPlanes = null) {
  const fullSerialized = JSON.stringify(msg);
  assert.equal(
    fullSerialized.includes('"allPlanes"'),
    false,
    `[${label}] must not contain allPlanes before FINISHED: ${fullSerialized}`
  );
  assert.equal(
    fullSerialized.includes('"enemyPlanes"'),
    false,
    `[${label}] must not contain enemyPlanes: ${fullSerialized}`
  );
  assert.equal(
    fullSerialized.includes('"planeIndex"'),
    false,
    `[${label}] must not leak planeIndex: ${fullSerialized}`
  );

  // Strip verified own myPlanes before scanning for enemy plane objects (avoids false positives when random auto-placement shares a coordinate with own board)
  const sanitized = { ...msg, payload: msg.payload && typeof msg.payload === 'object' ? { ...msg.payload } : msg.payload };
  if (sanitized.payload && 'myPlanes' in sanitized.payload) {
    if (ownPlanes) {
      assert.deepEqual(sanitized.payload.myPlanes, ownPlanes, `[${label}] myPlanes must strictly match own planes`);
    }
    delete sanitized.payload.myPlanes;
  }

  const serializedWithoutOwn = JSON.stringify(sanitized);
  for (const ep of enemyPlanes) {
    const exactJson = JSON.stringify(ep);
    assert.equal(
      serializedWithoutOwn.includes(exactJson),
      false,
      `[${label}] leaked enemy plane ${exactJson}: ${serializedWithoutOwn}`
    );
  }
}

function findNonOccupiedCell(planes) {
  const occupied = new Set();
  for (const p of planes) {
    for (const c of Rules.getPlaneCells(p)) {
      occupied.add(`${c.row},${c.col}`);
    }
  }
  for (let r = 0; r < 10; r += 1) {
    for (let c = 0; c < 10; c += 1) {
      if (!occupied.has(`${r},${c}`)) {
        return { row: r, col: c };
      }
    }
  }
  throw new Error('No empty cell found');
}

function createMaskedClientFrame(opcode, payloadBuf, fin = true) {
  const mask = crypto.randomBytes(4);
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.allocUnsafe(2);
    header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    header[1] = 0x80 | len;
  } else if (len < 65536) {
    header = Buffer.allocUnsafe(4);
    header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.allocUnsafe(10);
    header[0] = (fin ? 0x80 : 0x00) | (opcode & 0x0f);
    header[1] = 0x80 | 127;
    header.writeUInt32BE(0, 2);
    header.writeUInt32BE(len, 6);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payloadBuf[i] ^ mask[i & 3];
  }
  return Buffer.concat([header, mask, masked]);
}

function parseServerFrames(buf) {
  const frames = [];
  let offset = 0;
  while (offset + 2 <= buf.length) {
    const fin = (buf[offset] & 0x80) !== 0;
    const opcode = buf[offset] & 0x0f;
    let len = buf[offset + 1] & 0x7f;
    let headerLen = 2;
    if (len === 126) {
      if (offset + 4 > buf.length) break;
      len = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    } else if (len === 127) {
      if (offset + 10 > buf.length) break;
      len = buf.readUInt32BE(offset + 2) * 4294967296 + buf.readUInt32BE(offset + 6);
      headerLen = 10;
    }
    if (offset + headerLen + len > buf.length) break;
    const payload = buf.subarray(offset + headerLen, offset + headerLen + len);
    frames.push({ fin, opcode, payload });
    offset += headerLen + len;
  }
  return { frames, remaining: buf.subarray(offset) };
}

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

async function runAll() {
  const app = createAppServer({
    port: 0,
    host: '127.0.0.1',
    placeTimeoutMs: 400,
    turnTimeoutMs: 250,
    reconnectGraceMs: 2000,
    roomIdleTtlMs: 60000,
    heartbeatIntervalMs: 0
  });

  const info = await app.start();
  const baseUrl = info.url;
  const wsUrl = info.wsUrl;

  try {
    // Shared state across ordered end-to-end match flow (a -> g)
    let c1;
    let c2;
    let c1Joined;
    let c2Joined;
    let match1FirstTurn;
    let match2FirstTurn;
    let activeClient;
    let passiveClient;
    let activePlanes;
    let passivePlanes;
    let activeId;
    let passiveId;

    // 1. Default config, HTTP endpoints & static image serving checks
    await test('Default timers (1-min placement), sticker catalog, HTTP /health, /shared/rules.js, static sticker images & traversal protection', async () => {
      assert.equal(DEFAULT_PLACE_TIMEOUT_MS, 60000);
      const defaultRm = new RoomManager();
      assert.equal(defaultRm.placeTimeoutMs, 60000);
      defaultRm.dispose();

      assert.deepEqual(CHAT_STICKERS, {
        hello: '你好',
        nani: '纳尼',
        smug: '得意',
        sad: '伤心',
        shy: '害羞',
        think: '思考',
        angry: '生气'
      });
      assert.equal(MIME_TYPES['.png'], 'image/png');
      assert.equal(MIME_TYPES['.webp'], 'image/webp');

      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);
      const healthJson = await healthRes.json();
      assert.equal(healthJson.ok, true);
      assert.equal(typeof healthJson.rooms, 'number');
      assert.equal(typeof healthJson.clients, 'number');

      const rulesRes = await fetch(`${baseUrl}/shared/rules.js`);
      assert.equal(rulesRes.status, 200);
      assert.match(rulesRes.headers.get('content-type') || '', /javascript/);
      assert.equal(rulesRes.headers.get('cache-control'), 'no-cache');
      const rulesText = await rulesRes.text();
      assert.ok(rulesText.includes('PLANE_TEMPLATES'));

      const traversalRes = await fetch(`${baseUrl}/..%2fserver/index.js`);
      assert.ok(traversalRes.status === 403 || traversalRes.status === 404);

      // Verify static image serving for /stickers/*.png and /stickers/*.webp via isolated temp publicDir
      const tmpPub = fs.mkdtempSync(path.join(os.tmpdir(), 'fph-stickers-'));
      const stickersDir = path.join(tmpPub, 'stickers');
      fs.mkdirSync(stickersDir, { recursive: true });
      fs.writeFileSync(path.join(stickersDir, 'hello.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      fs.writeFileSync(path.join(stickersDir, 'sample.webp'), Buffer.from('RIFF....WEBP'));
      const imgServer = createAppServer({ port: 0, host: '127.0.0.1', publicDir: tmpPub, heartbeatIntervalMs: 0 });
      try {
        const imgInfo = await imgServer.start();
        const pngRes = await fetch(`${imgInfo.url}/stickers/hello.png`);
        assert.equal(pngRes.status, 200);
        assert.equal(pngRes.headers.get('content-type'), 'image/png');
        assert.match(pngRes.headers.get('cache-control') || '', /max-age=/);

        const webpRes = await fetch(`${imgInfo.url}/stickers/sample.webp`);
        assert.equal(webpRes.status, 200);
        assert.equal(webpRes.headers.get('content-type'), 'image/webp');
        assert.match(webpRes.headers.get('cache-control') || '', /max-age=/);
      } finally {
        await imgServer.stop();
        fs.rmSync(tmpPub, { recursive: true, force: true });
      }
    });

    // 2. Required nickname & unique-per-room nickname validation
    await test('Required nickname (NICKNAME_REQUIRED) & duplicate nickname rejection (DUPLICATE_NICKNAME, case-insensitive)', async () => {
      const a = await new TestWsClient(wsUrl).connect();
      const b = await new TestWsClient(wsUrl).connect();

      // Missing / blank nicknames rejected across join_or_create, create_room, join_room
      a.send('join_or_create', { roomCode: 'NKM234' });
      assert.equal((await a.waitFor('error')).payload.code, 'NICKNAME_REQUIRED');

      a.send('join_or_create', { roomCode: 'NKM234', nickname: '   ' });
      assert.equal((await a.waitFor('error')).payload.code, 'NICKNAME_REQUIRED');

      a.send('create_room', { nickname: '' });
      assert.equal((await a.waitFor('error')).payload.code, 'NICKNAME_REQUIRED');

      // Player A creates room with valid nickname 'Ytr'
      a.send('join_or_create', { roomCode: 'NKM234', nickname: '  Ytr  ' });
      const joinedA = await a.waitFor('room_joined');
      await a.waitFor('room_state');
      assert.equal(joinedA.payload.nickname, 'Ytr');

      // Player B tries missing nickname on join_room -> NICKNAME_REQUIRED
      b.send('join_room', { roomCode: 'NKM234', nickname: '   ' });
      assert.equal((await b.waitFor('error')).payload.code, 'NICKNAME_REQUIRED');

      // Player B tries exact duplicate 'Ytr' -> DUPLICATE_NICKNAME
      b.send('join_or_create', { roomCode: 'NKM234', nickname: 'Ytr' });
      assert.equal((await b.waitFor('error')).payload.code, 'DUPLICATE_NICKNAME');

      // Player B tries case-insensitive duplicate 'ytr' -> DUPLICATE_NICKNAME (and still not added)
      b.send('join_or_create', { roomCode: 'NKM234', nickname: ' ytr ' });
      assert.equal((await b.waitFor('error')).payload.code, 'DUPLICATE_NICKNAME');
      assert.equal(app.roomManager.getRoom('NKM234').players.length, 1);

      // Player B uses distinct nickname '061' -> joins cleanly and transitions to PLACING!
      b.send('join_or_create', { roomCode: 'NKM234', nickname: '061' });
      const joinedB = await b.waitFor('room_joined');
      assert.equal(joinedB.payload.nickname, '061');
      const [stA, stB] = await Promise.all([
        a.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING'),
        b.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING')
      ]);
      assert.equal(stA.payload.players.length, 2);
      assert.equal(stB.payload.players.length, 2);

      a.send('leave_room', {});
      await a.waitFor('room_left');
      b.send('leave_room', {});
      await b.waitFor('room_left');
      await a.close();
      await b.close();
    });

    // 3. Random room creation code format & join_room check
    await test('create_room generates 6-char code excluding 0/O/1/I and supports join_room + leave_room', async () => {
      const a = await new TestWsClient(wsUrl).connect();
      const b = await new TestWsClient(wsUrl).connect();

      a.send('create_room', { nickname: '061' });
      const joinedA = await a.waitFor('room_joined');
      const stateA = await a.waitFor('room_state');

      assert.match(joinedA.payload.roomCode, /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/);
      assert.equal(/[01IO]/.test(joinedA.payload.roomCode), false);
      assert.equal(stateA.payload.status, 'WAITING');
      assert.equal(stateA.payload.players.length, 1);

      // Ping/pong
      a.send('ping', {});
      const pong = await a.waitFor('pong');
      assert.equal(typeof pong.payload.serverNow, 'number');

      // Join by code
      b.send('join_room', { roomCode: joinedA.payload.roomCode.toLowerCase(), nickname: 'ytr' });
      const joinedB = await b.waitFor('room_joined');
      const [placingA, placingB] = await Promise.all([
        a.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING'),
        b.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING')
      ]);

      assert.equal(joinedB.payload.seat, 1);
      assert.equal(placingA.payload.status, 'PLACING');
      assert.equal(placingB.payload.status, 'PLACING');

      // Clean leave
      a.send('leave_room', {});
      await a.waitFor('room_left');
      const overB = await b.waitFor('game_over');
      assert.equal(overB.payload.reason, 'OPPONENT_LEFT');
      assert.equal(overB.payload.winnerId, joinedB.payload.playerId);

      b.send('leave_room', {});
      await b.waitFor('room_left');

      await a.close();
      await b.close();
    });

    // 4. (a) Same room code via join_or_create -> auto enters PLACING with phaseEndsAt
    await test('(a) Two players join_or_create with same code (case/hyphen insensitive) -> auto enters PLACING with phaseEndsAt', async () => {
      c1 = await new TestWsClient(wsUrl).connect();
      c2 = await new TestWsClient(wsUrl).connect();

      c1.send('join_or_create', { roomCode: 'k7m-9p2', nickname: '061' });
      c1Joined = await c1.waitFor('room_joined');
      const c1WaitState = await c1.waitFor('room_state');

      assert.equal(c1Joined.payload.roomCode, 'K7M9P2');
      assert.equal(c1Joined.payload.playerId, 'p1');
      assert.equal(c1Joined.payload.seat, 0);
      assert.ok(c1Joined.payload.playerToken.length >= 16);
      assert.equal(c1WaitState.payload.status, 'WAITING');
      assert.equal('allPlanes' in c1WaitState.payload, false);

      c2.send('join_or_create', { roomCode: '  K7M 9P2 ', nickname: 'ytr' });
      c2Joined = await c2.waitFor('room_joined');
      const [s1, s2] = await Promise.all([
        c1.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING'),
        c2.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING')
      ]);

      assert.equal(c2Joined.payload.roomCode, 'K7M9P2');
      assert.equal(c2Joined.payload.playerId, 'p2');
      assert.equal(c2Joined.payload.seat, 1);

      assert.equal(s1.payload.status, 'PLACING');
      assert.equal(s2.payload.status, 'PLACING');
      assert.ok(typeof s1.payload.phaseEndsAt === 'number' && s1.payload.phaseEndsAt > s1.payload.serverNow);
      assert.ok(typeof s2.payload.phaseEndsAt === 'number' && s2.payload.phaseEndsAt > s2.payload.serverNow);
      assert.equal('allPlanes' in s1.payload, false);
      assert.equal('allPlanes' in s2.payload, false);
    });

    // 4. (b) Early placement finish -> immediately enters PLAYING + strict anti-cheat
    await test('(b) Early placement finish enters PLAYING immediately & enforces strict anti-cheat', async () => {
      // Invalid placement rejected
      c1.send('submit_planes', { planes: [PLANES_P1[0]] });
      const badErr = await c1.waitFor('error');
      assert.equal(badErr.payload.code, 'INVALID_PLACEMENT');

      const startedAt = Date.now();

      // Player 1 submits valid planes
      c1.send('submit_planes', { planes: PLANES_P1 });
      const [r1a, r1b] = await Promise.all([
        c1.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p1'),
        c2.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p1')
      ]);
      assert.equal(r1a.payload.autoPlaced, false);
      assert.equal(r1b.payload.autoPlaced, false);
      assertNoEnemyPlaneLeak(r1b, PLANES_P1, 'player_ready to p2');

      // Player 2 submits valid planes -> immediate PLAYING transition
      c2.send('submit_planes', { planes: PLANES_P2 });
      const [g1, g2] = await Promise.all([
        c1.waitFor('game_start'),
        c2.waitFor('game_start')
      ]);

      const elapsed = Date.now() - startedAt;
      assert.ok(elapsed < 350, `Expected immediate start on early finish (<350ms), took ${elapsed}ms`);

      assert.equal(g1.payload.firstTurn, g2.payload.firstTurn);
      assert.ok(g1.payload.firstTurn === 'p1' || g1.payload.firstTurn === 'p2');
      match1FirstTurn = g1.payload.firstTurn;
      assert.deepEqual(g1.payload.myPlanes, PLANES_P1);
      assert.deepEqual(g2.payload.myPlanes, PLANES_P2);
      assert.ok(g1.payload.turnEndsAt > g1.payload.serverNow);
      assert.equal(g1.payload.turnDurationMs, 250);

      // Strict anti-cheat check across ALL messages received by c1 and c2 so far
      for (const msg of c1.history) {
        assertNoEnemyPlaneLeak(msg, PLANES_P2, `c1 history ${msg.type}`);
      }
      for (const msg of c2.history) {
        assertNoEnemyPlaneLeak(msg, PLANES_P1, `c2 history ${msg.type}`);
      }

      // Bind active/passive helpers based on who got firstTurn
      if (match1FirstTurn === 'p1') {
        activeClient = c1; passiveClient = c2;
        activePlanes = PLANES_P1; passivePlanes = PLANES_P2;
        activeId = 'p1'; passiveId = 'p2';
      } else {
        activeClient = c2; passiveClient = c1;
        activePlanes = PLANES_P2; passivePlanes = PLANES_P1;
        activeId = 'p2'; passiveId = 'p1';
      }
    });

    // 5. (c) Alternating attacks (MISS / HIT / KILL with NO body reveal) + out-of-turn & duplicate rejections
    await test('(c) Alternating MISS/HIT/KILL (no body reveal), out-of-turn rejection, duplicate rejection', async () => {
      // Out-of-turn rejection
      passiveClient.send('attack', { row: 0, col: 0 });
      const turnErr = await passiveClient.waitFor('error');
      assert.equal(turnErr.payload.code, 'NOT_YOUR_TURN');

      // Out-of-bounds rejection
      activeClient.send('attack', { row: 10, col: 0 });
      const oobErr = await activeClient.waitFor('error');
      assert.equal(oobErr.payload.code, 'INVALID_ATTACK');

      // 1) Active player fires MISS
      const missCell = findNonOccupiedCell(passivePlanes);
      activeClient.send('attack', missCell);
      const [mResA, mResP] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);
      assert.equal(mResA.payload.attackerId, activeId);
      assert.equal(mResA.payload.result, 'MISS');
      assert.equal(mResA.payload.nextTurn, passiveId);
      assert.equal(mResA.payload.enemyRemain, 3);
      assert.equal(mResP.payload.myRemain, 3);
      assertNoEnemyPlaneLeak(mResA, passivePlanes, 'MISS attack_result');

      // 2) Passive player fires HIT (body cell of activePlanes[0])
      const activeBody0 = Rules.getPlaneCells(activePlanes[0])[1];
      passiveClient.send('attack', { row: activeBody0.row, col: activeBody0.col });
      const [hResA, hResP] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);
      assert.equal(hResP.payload.attackerId, passiveId);
      assert.equal(hResP.payload.result, 'HIT');
      assert.equal(hResP.payload.nextTurn, activeId);
      assert.equal(hResP.payload.enemyRemain, 3);
      assert.equal(hResA.payload.myRemain, 3);
      assertNoEnemyPlaneLeak(hResP, activePlanes, 'HIT attack_result');

      // 3) Active player tries duplicate cell -> rejected, still active player's turn!
      activeClient.send('attack', missCell);
      const dupErr = await activeClient.waitFor('error');
      assert.equal(dupErr.payload.code, 'INVALID_ATTACK');

      // 4) Active player fires KILL on passivePlanes[0] head -> NO body reveal!
      const p0Head = { row: passivePlanes[0].row, col: passivePlanes[0].col };
      activeClient.send('attack', p0Head);
      const [kResA, kResP] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);
      assert.equal(kResA.payload.result, 'KILL');
      assert.equal(kResA.payload.destroyedCount, 1);
      assert.equal(kResA.payload.enemyRemain, 2);
      assert.equal(kResP.payload.myRemain, 2);
      assert.equal(kResA.payload.nextTurn, passiveId);
      assert.equal('cells' in kResA.payload, false);
      assert.equal('revealedCells' in kResA.payload, false);
      assert.equal('body' in kResA.payload, false);
      assertNoEnemyPlaneLeak(kResA, passivePlanes, 'KILL attack_result');
    });

    // 6. (d) Turn timeout (250ms in test) -> broadcasts turn_timeout and SKIPS turn cleanly (no fire, no forfeit)
    await test('(d) Turn timeout skips turn cleanly to opponent without firing or forfeiting', async () => {
      // Currently it is passiveId's turn; wait >250ms without sending any attack
      const [tA, tP] = await Promise.all([
        activeClient.waitFor('turn_timeout', 1500),
        passiveClient.waitFor('turn_timeout', 1500)
      ]);

      assert.equal(tA.payload.skippedPlayerId, passiveId);
      assert.equal(tA.payload.nextTurn, activeId);
      assert.equal(tP.payload.skippedPlayerId, passiveId);
      assert.equal(tP.payload.nextTurn, activeId);
      assert.ok(tA.payload.turnEndsAt > tA.payload.serverNow);
      assert.equal(tA.payload.turnDurationMs, 250);

      // Verify body cell of already-killed passivePlanes[0] is STILL attackable (confirming no reveal-on-kill!)
      const killedPlaneBody = Rules.getPlaneCells(passivePlanes[0])[2];
      activeClient.send('attack', { row: killedPlaneBody.row, col: killedPlaneBody.col });
      const [bResA, bResP] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);
      assert.equal(bResA.payload.result, 'HIT');
      assert.equal(bResA.payload.nextTurn, passiveId);
      assert.equal(bResP.payload.myRemain, 2);
    });

    // 7. (e) Destroying all 3 enemy heads -> broadcasts game_over with winnerId and full allPlanes reveal
    await test('(e) Destroying all 3 enemy heads broadcasts game_over with winnerId and full allPlanes reveal', async () => {
      // Passive player makes a harmless MISS so turn returns to active player
      const pMiss = findNonOccupiedCell(activePlanes);
      passiveClient.send('attack', pMiss);
      await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);

      // Active player kills head #2
      activeClient.send('attack', { row: passivePlanes[1].row, col: passivePlanes[1].col });
      const [k2A] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);
      assert.equal(k2A.payload.result, 'KILL');
      assert.equal(k2A.payload.destroyedCount, 2);
      assert.equal(k2A.payload.enemyRemain, 1);

      // Let passive player's turn skip OR have passive player shoot another cell; shoot another cell to be fast
      const activeHead0 = { row: activePlanes[0].row, col: activePlanes[0].col };
      passiveClient.send('attack', activeHead0);
      await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result')
      ]);

      // Active player kills head #3 -> WIN!
      activeClient.send('attack', { row: passivePlanes[2].row, col: passivePlanes[2].col });
      const [k3A, k3P, overA, overP] = await Promise.all([
        activeClient.waitFor('attack_result'),
        passiveClient.waitFor('attack_result'),
        activeClient.waitFor('game_over'),
        passiveClient.waitFor('game_over')
      ]);

      assert.equal(k3A.payload.result, 'KILL');
      assert.equal(k3A.payload.destroyedCount, 3);
      assert.equal(k3A.payload.enemyRemain, 0);
      assert.equal(k3A.payload.nextTurn, null);
      assert.equal(k3P.payload.myRemain, 0);

      assert.equal(overA.payload.winnerId, activeId);
      assert.equal(overP.payload.winnerId, activeId);
      assert.equal(overA.payload.reason, 'ALL_DESTROYED');
      assert.deepEqual(overA.payload.allPlanes.p1, PLANES_P1);
      assert.deepEqual(overA.payload.allPlanes.p2, PLANES_P2);
      assert.deepEqual(overP.payload.allPlanes.p1, PLANES_P1);
      assert.deepEqual(overP.payload.allPlanes.p2, PLANES_P2);
      assert.equal(overA.payload.stats[activeId].kills, 3);
      assert.equal(overA.payload.stats[passiveId].timeouts, 1);
    });

    // 8. (f) Rematch -> returns to PLACING + placement timeout auto-fills unready player + alternates firstTurn
    await test('(f) Rematch returns to PLACING; 400ms placement timeout auto-fills unready player & alternates firstTurn', async () => {
      c1.drainQueue();
      c2.drainQueue();

      c1.send('rematch', {});
      const [rm1a, rm1b] = await Promise.all([
        c1.waitFor('rematch_status'),
        c2.waitFor('rematch_status')
      ]);
      assert.deepEqual(rm1a.payload.votes, ['p1']);
      assert.deepEqual(rm1b.payload.votes, ['p1']);

      c2.send('rematch', {});
      const [rm2a, rm2b, st1, st2] = await Promise.all([
        c1.waitFor((m) => m.type === 'rematch_status' && m.payload.votes.length === 2),
        c2.waitFor((m) => m.type === 'rematch_status' && m.payload.votes.length === 2),
        c1.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING'),
        c2.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING')
      ]);

      assert.equal(rm2a.payload.votes.length, 2);
      assert.equal(rm2b.payload.votes.length, 2);
      assert.equal(st1.payload.matchNumber, 2);
      assert.equal(st2.payload.matchNumber, 2);
      assert.equal('allPlanes' in st1.payload, false);
      assert.equal('allPlanes' in st2.payload, false);
      assert.deepEqual(st1.payload.myAttacks, {});
      assert.deepEqual(st2.payload.myAttacks, {});

      // Only c1 submits planes; c2 intentionally does NOT submit and lets 400ms timeout fire
      c1.send('submit_planes', { planes: PLANES_P1 });
      await Promise.all([
        c1.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p1'),
        c2.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p1')
      ]);

      // Wait for timeout auto-place for p2 and game_start for both
      const [autoP2, readyP2ForC1, readyP2ForC2, gs1, gs2] = await Promise.all([
        c2.waitFor('auto_placed', 2000),
        c1.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p2', 2000),
        c2.waitFor((m) => m.type === 'player_ready' && m.payload.playerId === 'p2', 2000),
        c1.waitFor('game_start', 2000),
        c2.waitFor('game_start', 2000)
      ]);

      assert.equal(autoP2.payload.playerId, 'p2');
      assert.equal(Rules.validatePlacement(autoP2.payload.planes).valid, true);
      assert.equal(readyP2ForC1.payload.autoPlaced, true);
      assert.equal(readyP2ForC2.payload.autoPlaced, true);
      assert.deepEqual(gs2.payload.myPlanes, autoP2.payload.planes);
      assert.equal(gs2.payload.autoPlaced, true);
      assert.equal(gs1.payload.autoPlaced, false);

      // Verify c1 NEVER received auto_placed or p2's auto-generated planes!
      const c1AutoPlaced = c1.history.filter((m) => m.type === 'auto_placed');
      assert.equal(c1AutoPlaced.length, 0);
      assertNoEnemyPlaneLeak(readyP2ForC1, autoP2.payload.planes, 'readyP2ForC1', PLANES_P1);
      assertNoEnemyPlaneLeak(gs1, autoP2.payload.planes, 'gs1', PLANES_P1);

      // Verify firstTurn alternated from Match 1!
      match2FirstTurn = gs1.payload.firstTurn;
      assert.equal(match2FirstTurn, gs2.payload.firstTurn);
      assert.notEqual(match2FirstTurn, match1FirstTurn);
    });

    // 9. (g) Disconnect + reconnect with playerToken restores full room state
    await test('(g) Disconnect + reconnect with playerToken restores full room state seamlessly', async () => {
      // Make one attack in Match 2 first so attacks state is non-empty
      const shooter = match2FirstTurn === 'p1' ? c1 : c2;
      const other = match2FirstTurn === 'p1' ? c2 : c1;
      shooter.send('attack', { row: 5, col: 5 });
      await Promise.all([
        shooter.waitFor('attack_result'),
        other.waitFor('attack_result')
      ]);

      // Now disconnect c1 abruptly and verify c2 receives peer_status { online: false }
      await c1.close();
      const offlineMsg = await c2.waitFor((m) => m.type === 'peer_status' && m.payload.playerId === 'p1');
      assert.equal(offlineMsg.payload.online, false);

      // Reconnect as p1 using a brand new WebSocket + original playerToken
      const c1Reconnected = await new TestWsClient(wsUrl).connect();
      c1Reconnected.send('reconnect', {
        roomCode: c1Joined.payload.roomCode,
        playerToken: c1Joined.payload.playerToken
      });

      const [rejoined, restoredState, onlineMsg] = await Promise.all([
        c1Reconnected.waitFor('room_joined'),
        c1Reconnected.waitFor('room_state'),
        c2.waitFor((m) => m.type === 'peer_status' && m.payload.playerId === 'p1' && m.payload.online === true)
      ]);

      assert.equal(rejoined.payload.playerId, 'p1');
      assert.equal(rejoined.payload.roomCode, 'K7M9P2');
      assert.equal(onlineMsg.payload.online, true);

      assert.equal(restoredState.payload.status, 'PLAYING');
      assert.equal(restoredState.payload.myPlayerId, 'p1');
      assert.deepEqual(restoredState.payload.myPlanes, PLANES_P1);
      assert.equal('allPlanes' in restoredState.payload, false);
      assert.ok(restoredState.payload.turn === 'p1' || restoredState.payload.turn === 'p2');
      assert.ok(restoredState.payload.turnEndsAt > 0);
      // Verify the 5,5 shot made prior to disconnect was preserved
      const totalSavedShots = Object.keys(restoredState.payload.myAttacks).length
        + Object.keys(restoredState.payload.enemyAttacks).length;
      assert.ok(totalSavedShots >= 1, 'Expected pre-disconnect attack history to be preserved');

      // Verify reconnected socket can continue actively playing
      if (restoredState.payload.turn !== 'p1') {
        await c1Reconnected.waitFor((m) => m.type === 'turn_timeout' && m.payload.nextTurn === 'p1', 1500);
      }
      c1Reconnected.send('attack', { row: 6, col: 6 });
      const [postReconA, postReconB] = await Promise.all([
        c1Reconnected.waitFor((m) => m.type === 'attack_result' && m.payload.row === 6 && m.payload.col === 6),
        c2.waitFor((m) => m.type === 'attack_result' && m.payload.row === 6 && m.payload.col === 6)
      ]);
      assert.equal(postReconA.payload.attackerId, 'p1');
      assert.equal(postReconB.payload.attackerId, 'p1');

      // Invalid token rejected cleanly
      const rogue = await new TestWsClient(wsUrl).connect();
      rogue.send('reconnect', { roomCode: 'K7M9P2', playerToken: 'invalid-token-0000' });
      const rogueErr = await rogue.waitFor('error');
      assert.equal(rogueErr.payload.code, 'RECONNECT_FAILED');

      await rogue.close();
      await c1Reconnected.close();
      await c2.close();
    });

    // 11. Online chat (50-char text + built-in stickers + validation + cooldown + reconnect history)
    await test('Online chat: 50-char text & 7 built-in stickers, validation, cooldown, and reconnect chatMessages', async () => {
      const a = await new TestWsClient(wsUrl).connect();
      const b = await new TestWsClient(wsUrl).connect();

      // Outside room -> NOT_IN_ROOM
      a.send('chat_send', { text: 'hello' });
      const notInRoomErr = await a.waitFor('error');
      assert.equal(notInRoomErr.payload.code, 'NOT_IN_ROOM');

      // Join same room with distinct nicknames
      a.send('join_or_create', { roomCode: 'CHT529', nickname: '061' });
      const joinedA = await a.waitFor('room_joined');
      const waitStateA = await a.waitFor('room_state');
      assert.deepEqual(waitStateA.payload.chatMessages, []);

      b.send('join_or_create', { roomCode: 'CHT529', nickname: 'ytr' });
      await b.waitFor('room_joined');
      await Promise.all([
        a.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING'),
        b.waitFor((m) => m.type === 'room_state' && m.payload.status === 'PLACING')
      ]);

      // Valid Chinese + emoji + newline normalization -> kind: 'text'
      a.send('chat_send', { text: '  你好呀！🚀\n准备起飞  ' });
      const [msgA1, msgB1] = await Promise.all([
        a.waitFor('chat_message'),
        b.waitFor('chat_message')
      ]);
      assert.equal(msgA1.payload.kind, 'text');
      assert.equal(msgA1.payload.senderId, 'p1');
      assert.equal(msgA1.payload.senderNickname, '061');
      assert.equal(msgA1.payload.text, '你好呀！🚀 准备起飞');
      assert.equal(typeof msgA1.payload.id, 'string');
      assert.equal(typeof msgA1.payload.sentAt, 'number');
      assert.deepEqual(msgB1.payload, msgA1.payload);

      // Immediate second send from same player trips 400ms cooldown
      a.send('chat_send', { text: '太快啦' });
      const rateErr = await a.waitFor('error');
      assert.equal(rateErr.payload.code, 'CHAT_RATE_LIMIT');

      // Invalid stickerId rejected cleanly -> INVALID_STICKER (does not trip cooldown)
      b.send('chat_send', { stickerId: 'unknown_sticker' });
      assert.equal((await b.waitFor('error')).payload.code, 'INVALID_STICKER');

      b.send('chat_send', { stickerId: '' });
      assert.equal((await b.waitFor('error')).payload.code, 'INVALID_STICKER');

      // Empty / whitespace-only -> CHAT_EMPTY
      b.send('chat_send', { text: '   \r\n  ' });
      const emptyErr = await b.waitFor('error');
      assert.equal(emptyErr.payload.code, 'CHAT_EMPTY');

      // 51 Unicode code points -> CHAT_TOO_LONG
      const text51 = '航'.repeat(50) + '🚀';
      assert.equal(Array.from(text51).length, 51);
      b.send('chat_send', { text: text51 });
      const tooLongErr = await b.waitFor('error');
      assert.equal(tooLongErr.payload.code, 'CHAT_TOO_LONG');

      // Exact 50 Unicode code points (including surrogate-pair emoji -> 51 UTF-16 code units, 50 code points) -> PASS
      const text50 = '航'.repeat(49) + '🚀';
      assert.equal(Array.from(text50).length, 50);
      assert.equal(text50.length, 51);
      b.send('chat_send', { text: text50 });
      const [msgA2, msgB2] = await Promise.all([
        a.waitFor('chat_message'),
        b.waitFor('chat_message')
      ]);
      assert.equal(msgA2.payload.kind, 'text');
      assert.equal(msgA2.payload.senderId, 'p2');
      assert.equal(msgA2.payload.senderNickname, 'ytr');
      assert.equal(msgA2.payload.text, text50);
      assert.deepEqual(msgB2.payload, msgA2.payload);

      // Wait past 400ms cooldown, then send built-in sticker 'nani' from player A
      await delay(420);
      a.send('chat_send', { stickerId: 'nani' });
      const [stkA, stkB] = await Promise.all([
        a.waitFor('chat_message'),
        b.waitFor('chat_message')
      ]);
      assert.equal(stkA.payload.kind, 'sticker');
      assert.equal(stkA.payload.senderId, 'p1');
      assert.equal(stkA.payload.senderNickname, '061');
      assert.equal(stkA.payload.stickerId, 'nani');
      assert.equal(stkA.payload.stickerLabel, '纳尼');
      assert.equal(stkA.payload.text, '[纳尼]');
      assert.equal(typeof stkA.payload.sentAt, 'number');
      assert.deepEqual(stkB.payload, stkA.payload);

      // Immediate second sticker from player A trips 400ms cooldown
      a.send('chat_send', { stickerId: 'smug' });
      assert.equal((await a.waitFor('error')).payload.code, 'CHAT_RATE_LIMIT');

      // Disconnect & reconnect player A -> receives full chatMessages (both text & sticker) in room_state
      await a.close();
      await b.waitFor((m) => m.type === 'peer_status' && m.payload.playerId === 'p1' && m.payload.online === false);

      const aRecon = await new TestWsClient(wsUrl).connect();
      aRecon.send('reconnect', {
        roomCode: joinedA.payload.roomCode,
        playerToken: joinedA.payload.playerToken
      });
      await aRecon.waitFor('room_joined');
      const restored = await aRecon.waitFor('room_state');
      assert.equal(Array.isArray(restored.payload.chatMessages), true);
      assert.equal(restored.payload.chatMessages.length, 3);
      assert.equal(restored.payload.chatMessages[0].kind, 'text');
      assert.equal(restored.payload.chatMessages[0].text, '你好呀！🚀 准备起飞');
      assert.equal(restored.payload.chatMessages[1].kind, 'text');
      assert.equal(restored.payload.chatMessages[1].text, text50);
      assert.equal(restored.payload.chatMessages[2].kind, 'sticker');
      assert.equal(restored.payload.chatMessages[2].stickerId, 'nani');
      assert.equal(restored.payload.chatMessages[2].stickerLabel, '纳尼');
      assert.equal(restored.payload.chatMessages[2].text, '[纳尼]');

      await aRecon.close();
      await b.close();
    });

    // 11. Low-level RFC 6455 test: fragmented continuation frames, 1-byte TCP chunking, multi-frame chunk, ping/pong
    await test('RFC 6455 raw frame edge cases: fragmented continuation, partial TCP chunks, coalesced frames, WS ping/pong', async () => {
      await new Promise((resolve, reject) => {
        const socket = net.createConnection({ host: '127.0.0.1', port: info.port });
        const wsKey = crypto.randomBytes(16).toString('base64');
        const expectedAccept = crypto
          .createHash('sha1')
          .update(wsKey + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
          .digest('base64');

        let upgraded = false;
        let rxBuf = Buffer.alloc(0);
        const receivedFrames = [];

        const timeout = setTimeout(() => {
          socket.destroy();
          reject(new Error('Raw RFC 6455 test timed out'));
        }, 3000);

        socket.on('error', (err) => {
          clearTimeout(timeout);
          reject(err);
        });

        socket.on('connect', () => {
          socket.write([
            'GET /ws HTTP/1.1',
            `Host: 127.0.0.1:${info.port}`,
            'Upgrade: websocket',
            'Connection: Upgrade',
            `Sec-WebSocket-Key: ${wsKey}`,
            'Sec-WebSocket-Version: 13'
          ].join('\r\n') + '\r\n\r\n');
        });

        socket.on('data', (chunk) => {
          rxBuf = Buffer.concat([rxBuf, chunk]);
          if (!upgraded) {
            const sep = rxBuf.indexOf('\r\n\r\n');
            if (sep === -1) return;
            const headerText = rxBuf.subarray(0, sep).toString('utf8');
            assert.ok(headerText.startsWith('HTTP/1.1 101'));
            assert.ok(headerText.includes(`Sec-WebSocket-Accept: ${expectedAccept}`));
            upgraded = true;
            rxBuf = rxBuf.subarray(sep + 4);

            // 1) Fragmented JSON ping message split across 2 frames WITH an interleaved WS control Ping frame!
            const part1 = createMaskedClientFrame(0x1, Buffer.from('{"type":"pi', 'utf8'), false);
            const wsPing = createMaskedClientFrame(0x9, Buffer.from('hb-42', 'utf8'), true);
            const part2 = createMaskedClientFrame(0x0, Buffer.from('ng","payload":{}}', 'utf8'), true);
            // 2) Coalesced second JSON ping frame + medium (>125 bytes) JSON frame (16-bit extended length)
            const msg2 = createMaskedClientFrame(0x1, Buffer.from('{"type":"ping","payload":{}}', 'utf8'), true);
            const bigPad = 'x'.repeat(200);
            const msg3 = createMaskedClientFrame(
              0x1,
              Buffer.from(JSON.stringify({ type: 'ping', payload: { pad: bigPad } }), 'utf8'),
              true
            );

            // Send part1 byte-by-byte to exercise partial TCP buffering, then send remaining frames coalesced!
            const combined = Buffer.concat([part1, wsPing, part2, msg2, msg3]);
            socket.write(combined.subarray(0, 3));
            setTimeout(() => socket.write(combined.subarray(3, 9)), 5);
            setTimeout(() => socket.write(combined.subarray(9)), 12);
          }

          if (upgraded && rxBuf.length > 0) {
            const parsed = parseServerFrames(rxBuf);
            rxBuf = parsed.remaining;
            receivedFrames.push(...parsed.frames);

            // Expect: 1 WS Pong ('hb-42') + 3 JSON text 'pong' responses = 4 frames
            if (receivedFrames.length >= 4) {
              clearTimeout(timeout);
              const wsPongs = receivedFrames.filter((f) => f.opcode === 0xA);
              const textMsgs = receivedFrames
                .filter((f) => f.opcode === 0x1)
                .map((f) => JSON.parse(f.payload.toString('utf8')));

              assert.equal(wsPongs.length, 1);
              assert.equal(wsPongs[0].payload.toString('utf8'), 'hb-42');
              assert.equal(textMsgs.length, 3);
              for (const m of textMsgs) {
                assert.equal(m.type, 'pong');
                assert.equal(typeof m.payload.serverNow, 'number');
              }

              // Clean close frame
              socket.write(createMaskedClientFrame(0x8, Buffer.from([0x03, 0xe8]), true));
              socket.end();
              resolve();
            }
          }
        });
      });
    });
  } finally {
    await app.stop();
    await delay(30);
  }

  if (process.exitCode && process.exitCode !== 0) {
    console.error('\nServer test suite FAILED.');
  } else {
    console.log(`\nAll ${passed} server test suites PASSED!`);
  }
}

runAll().catch((err) => {
  console.error('Unhandled test error:', err);
  process.exit(1);
});
