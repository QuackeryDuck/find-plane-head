import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const require = createRequire(import.meta.url);

const rulesPath = path.resolve(__dirname, '..', 'shared', 'rules.js');
const Rules = require(rulesPath);

let passed = 0;
function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`PASS: ${name}`);
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function planeKey(p) {
  return `${p.dir}:${p.row},${p.col}`;
}

function sortedPlaneKeys(planes) {
  return planes.map(planeKey).sort();
}

// 1. Constants & Templates geometry
test('Constants and 4 plane templates (10 unique cells each, exact geometry)', () => {
  assert.equal(Rules.BOARD_SIZE, 10);
  assert.equal(Rules.PLANE_COUNT, 3);
  assert.deepEqual(Rules.DIRS, ['UP', 'DOWN', 'LEFT', 'RIGHT']);

  const expectedTemplates = {
    UP: [[0, 0], [1, -2], [1, -1], [1, 0], [1, 1], [1, 2], [2, 0], [3, -1], [3, 0], [3, 1]],
    DOWN: [[0, 0], [-1, -2], [-1, -1], [-1, 0], [-1, 1], [-1, 2], [-2, 0], [-3, -1], [-3, 0], [-3, 1]],
    LEFT: [[0, 0], [-2, 1], [-1, 1], [0, 1], [1, 1], [2, 1], [0, 2], [-1, 3], [0, 3], [1, 3]],
    RIGHT: [[0, 0], [-2, -1], [-1, -1], [0, -1], [1, -1], [2, -1], [0, -2], [-1, -3], [0, -3], [1, -3]]
  };

  for (const dir of Rules.DIRS) {
    const tpl = Rules.PLANE_TEMPLATES[dir];
    assert.deepEqual(tpl, expectedTemplates[dir], `Template mismatch for ${dir}`);
    assert.equal(tpl.length, 10);
    assert.deepEqual(tpl[0], [0, 0]);

    const seen = new Set(tpl.map(([dr, dc]) => `${dr},${dc}`));
    assert.equal(seen.size, 10, `Template ${dir} must have 10 unique cells`);

    const cells = Rules.getPlaneCells({ row: 5, col: 5, dir });
    assert.equal(cells.length, 10);
    assert.equal(cells[0].isHead, true);
    assert.equal(cells[0].row, 5);
    assert.equal(cells[0].col, 5);
    for (let i = 1; i < 10; i += 1) {
      assert.equal(cells[i].isHead, false);
      assert.equal(cells[i].row, 5 + tpl[i][0]);
      assert.equal(cells[i].col, 5 + tpl[i][1]);
    }
  }

  assert.equal(Rules.rotateDir('UP'), 'RIGHT');
  assert.equal(Rules.rotateDir('RIGHT'), 'DOWN');
  assert.equal(Rules.rotateDir('DOWN'), 'LEFT');
  assert.equal(Rules.rotateDir('LEFT'), 'UP');
  assert.equal(Rules.rotateDir('INVALID'), 'UP');
});

// 2. Exact count of 168 valid single placements
test('168 valid single-plane placements on 10x10 board (42 per direction)', () => {
  const countsByDir = { UP: 0, DOWN: 0, LEFT: 0, RIGHT: 0 };
  let total = 0;

  for (const dir of Rules.DIRS) {
    for (let row = 0; row < 10; row += 1) {
      for (let col = 0; col < 10; col += 1) {
        if (Rules.isPlaneInBounds({ row, col, dir })) {
          countsByDir[dir] += 1;
          total += 1;
        }
      }
    }
  }

  assert.equal(countsByDir.UP, 42);
  assert.equal(countsByDir.DOWN, 42);
  assert.equal(countsByDir.LEFT, 42);
  assert.equal(countsByDir.RIGHT, 42);
  assert.equal(total, 168);
});

// 3. Random placement generation (200 trials)
test('generateRandomPlanes produces valid 3-plane non-overlapping boards across 200 trials', () => {
  const uniqueLayouts = new Set();

  for (let t = 0; t < 200; t += 1) {
    const planes = Rules.generateRandomPlanes();
    assert.equal(Array.isArray(planes), true);
    assert.equal(planes.length, 3);

    const check = Rules.validatePlacement(planes);
    assert.equal(check.valid, true, `Trial ${t} invalid: ${check.reason}`);
    assert.equal(check.conflicts.length, 0);
    assert.equal(check.outOfBounds.length, 0);

    // Double-check 30 unique occupied cells
    const occupied = new Set();
    for (const p of planes) {
      const cells = Rules.getPlaneCells(p);
      assert.equal(cells.length, 10);
      for (const c of cells) {
        assert.ok(c.row >= 0 && c.row < 10 && c.col >= 0 && c.col < 10);
        occupied.add(`${c.row},${c.col}`);
      }
    }
    assert.equal(occupied.size, 30);
    uniqueLayouts.add(sortedPlaneKeys(planes).join('|'));
  }

  assert.ok(uniqueLayouts.size > 150, `Expected high diversity, got ${uniqueLayouts.size}/200`);
});

// 4. Overlap & OOB validation
test('validatePartialPlacement and validatePlacement detect overlap, OOB, and count errors', () => {
  // Partial: 0, 1, 2, 3 valid planes
  assert.equal(Rules.validatePartialPlacement([]).valid, true);
  assert.equal(Rules.validatePlacement([]).valid, false);

  const pA = { row: 0, col: 2, dir: 'UP' };
  const pB = { row: 0, col: 7, dir: 'UP' };
  const pC = { row: 9, col: 4, dir: 'DOWN' };

  assert.equal(Rules.validatePartialPlacement([pA]).valid, true);
  assert.equal(Rules.validatePartialPlacement([pA, pB]).valid, true);
  assert.equal(Rules.validatePlacement([pA, pB]).valid, false);
  assert.equal(Rules.validatePlacement([pA, pB, pC]).valid, true);

  // Too many planes
  assert.equal(Rules.validatePartialPlacement([pA, pB, pC, { row: 5, col: 5, dir: 'UP' }]).valid, false);

  // Out of bounds plane
  const oobPlane = { row: 0, col: 0, dir: 'UP' }; // wing at col -2, -1
  assert.equal(Rules.isPlaneInBounds(oobPlane), false);
  const oobRes = Rules.validatePartialPlacement([oobPlane, pB]);
  assert.equal(oobRes.valid, false);
  assert.deepEqual(oobRes.outOfBounds, [0]);

  // Overlapping planes
  const pOverlap = { row: 0, col: 3, dir: 'UP' }; // overlaps pA wings/tail
  const ovRes = Rules.validatePartialPlacement([pA, pOverlap]);
  assert.equal(ovRes.valid, false);
  assert.ok(ovRes.conflicts.length > 0);
  assert.deepEqual(ovRes.conflictPlanes, [0, 1]);
  assert.equal(ovRes.outOfBounds.length, 0);

  // Combined OOB + overlap in full validatePlacement
  const combo = Rules.validatePlacement([oobPlane, pA, pOverlap]);
  assert.equal(combo.valid, false);
  assert.deepEqual(combo.outOfBounds, [0]);
  assert.ok(combo.conflicts.length > 0);
});

// 5. Non-reveal attack evaluation & head counting
test('evaluateAttack enforces MISS/HIT/KILL with NO reveal-on-kill and rejects invalid/repeat moves', () => {
  const planes = [
    { row: 0, col: 2, dir: 'UP' },
    { row: 0, col: 7, dir: 'UP' },
    { row: 9, col: 4, dir: 'DOWN' }
  ];
  assert.equal(Rules.validatePlacement(planes).valid, true);

  const attackMap = {};

  // Out-of-bounds rejections
  assert.equal(Rules.evaluateAttack(planes, -1, 0, attackMap).valid, false);
  assert.equal(Rules.evaluateAttack(planes, 10, 5, attackMap).valid, false);
  assert.equal(Rules.evaluateAttack(planes, 2, 10, attackMap).valid, false);
  assert.equal(Rules.evaluateAttack(planes, 1.5, 2, attackMap).valid, false);

  // MISS
  const miss = Rules.evaluateAttack(planes, 0, 0, attackMap);
  assert.deepEqual(Object.keys(miss).sort(), ['planeIndex', 'reason', 'result', 'valid']);
  assert.equal(miss.valid, true);
  assert.equal(miss.result, 'MISS');
  assert.equal(miss.planeIndex, -1);
  assert.equal(Object.keys(attackMap).length, 0, 'evaluateAttack must not mutate attackMap');
  attackMap['0,0'] = miss.result;

  // Repeat MISS rejected
  assert.equal(Rules.evaluateAttack(planes, 0, 0, attackMap).valid, false);

  // HIT on plane 0 body (row 1, col 2)
  const hit = Rules.evaluateAttack(planes, 1, 2, attackMap);
  assert.deepEqual(Object.keys(hit).sort(), ['planeIndex', 'reason', 'result', 'valid']);
  assert.equal(hit.valid, true);
  assert.equal(hit.result, 'HIT');
  assert.equal(hit.planeIndex, 0);
  attackMap['1,2'] = hit.result;
  assert.equal(Rules.countDestroyedHeads(planes, attackMap), 0);

  // KILL on plane 0 head (row 0, col 2) - CRITICAL: NO body reveal!
  const kill0 = Rules.evaluateAttack(planes, 0, 2, attackMap);
  assert.deepEqual(Object.keys(kill0).sort(), ['planeIndex', 'reason', 'result', 'valid']);
  assert.equal(kill0.valid, true);
  assert.equal(kill0.result, 'KILL');
  assert.equal(kill0.planeIndex, 0);
  assert.equal('cells' in kill0, false);
  assert.equal('revealedCells' in kill0, false);
  assert.equal('body' in kill0, false);
  attackMap['0,2'] = kill0.result;
  assert.equal(Rules.countDestroyedHeads(planes, attackMap), 1);

  // Verify plane 0 unattacked body cell (row 2, col 2) is STILL attackable and NOT auto-revealed!
  const bodyAfterKill = Rules.evaluateAttack(planes, 2, 2, attackMap);
  assert.equal(bodyAfterKill.valid, true);
  assert.equal(bodyAfterKill.result, 'HIT');
  assert.equal(bodyAfterKill.planeIndex, 0);

  // Destroy remaining 2 heads
  const kill1 = Rules.evaluateAttack(planes, 0, 7, attackMap);
  assert.equal(kill1.result, 'KILL');
  assert.equal(kill1.planeIndex, 1);
  attackMap['0,7'] = kill1.result;
  assert.equal(Rules.countDestroyedHeads(planes, attackMap), 2);

  const kill2 = Rules.evaluateAttack(planes, 9, 4, attackMap);
  assert.equal(kill2.result, 'KILL');
  assert.equal(kill2.planeIndex, 2);
  attackMap['9,4'] = kill2.result;
  assert.equal(Rules.countDestroyedHeads(planes, attackMap), 3);

  // Repeat KILL rejected
  assert.equal(Rules.evaluateAttack(planes, 9, 4, attackMap).valid, false);
});

// 6. Challenge code encoding/decoding (200 round-trips + corrupted-code rejection)
test('200 round-trips of encodePlanesToCode / decodeCodeToPlanes plus corrupted-code rejection', () => {
  const codePattern = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{3}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{3}$/;
  const alphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';

  const sampleCodes = [];

  for (let i = 0; i < 200; i += 1) {
    const planes = Rules.generateRandomPlanes();
    const code = Rules.encodePlanesToCode(planes);
    assert.match(code, codePattern, `Invalid code format: ${code}`);
    assert.equal(/[01IO]/.test(code), false, 'Code must not contain ambiguous 0/1/I/O');

    if (i < 10) {
      sampleCodes.push(code);
    }

    // Order invariance
    const reversedCode = Rules.encodePlanesToCode([planes[2], planes[0], planes[1]]);
    assert.equal(reversedCode, code);

    // Standard decode
    const dec = Rules.decodeCodeToPlanes(code);
    assert.equal(dec.ok, true, `Decode failed for ${code}: ${dec.error}`);
    assert.equal(dec.normalizedCode, code);
    assert.equal(dec.error, '');
    assert.deepEqual(sortedPlaneKeys(dec.planes), sortedPlaneKeys(planes));

    // Flexible formatting: lowercase, no hyphen, extra spaces
    const sloppy = `  ${code.replace('-', ' ').toLowerCase()}  `;
    const decSloppy = Rules.decodeCodeToPlanes(sloppy);
    assert.equal(decSloppy.ok, true);
    assert.equal(decSloppy.normalizedCode, code);
    assert.deepEqual(sortedPlaneKeys(decSloppy.planes), sortedPlaneKeys(planes));
  }

  // Invalid placement encode throws
  assert.throws(() => Rules.encodePlanesToCode([{ row: 0, col: 2, dir: 'UP' }]));
  assert.throws(() => Rules.encodePlanesToCode([
    { row: 0, col: 2, dir: 'UP' },
    { row: 0, col: 3, dir: 'UP' },
    { row: 9, col: 4, dir: 'DOWN' }
  ]));

  // Exhaustive single-character corruption test on 10 valid codes (10 * 6 * 31 = 1860 corruptions)
  for (const code of sampleCodes) {
    const raw6 = code.replace('-', '');
    for (let pos = 0; pos < 6; pos += 1) {
      for (const ch of alphabet) {
        if (ch === raw6[pos]) continue;
        const mutated = raw6.slice(0, pos) + ch + raw6.slice(pos + 1);
        const res = Rules.decodeCodeToPlanes(mutated);
        assert.equal(res.ok, false, `Single-char corruption must fail: ${code} -> ${mutated}`);
        assert.equal(res.planes, null);
        assert.ok(res.error.length > 0);
      }
    }
  }

  // Malformed codes
  const badInputs = ['', '   ', 'ABC', 'ABC-DE', 'ABC-DEFG', '000-000', '111-111', 'III-OOO', 'ABC-DE!', null, undefined, 123456];
  for (const bad of badInputs) {
    const res = Rules.decodeCodeToPlanes(bad);
    assert.equal(res.ok, false, `Expected failure for input: ${String(bad)}`);
    assert.equal(res.planes, null);
  }

  // Synthetic valid-CRC code encoding overlapping triple (indices 0,1,2 -> rank 0) must be rejected
  {
    const M = 776216;
    const mixed0 = (0 * 479741 + 291731) % M;
    const payload22 = ((1 & 0x3) << 20) | (mixed0 & 0xFFFFF);
    let crc = 0xA5;
    for (const byte of [(payload22 >>> 16) & 0xFF, (payload22 >>> 8) & 0xFF, payload22 & 0xFF]) {
      crc ^= byte;
      for (let b = 0; b < 8; b += 1) {
        crc = (crc & 0x80) !== 0 ? ((crc << 1) ^ 0x1D) & 0xFF : (crc << 1) & 0xFF;
      }
    }
    const raw30 = ((payload22 << 8) | crc) >>> 0;
    const obf30 = (raw30 ^ 0x2B5E9A73) >>> 0;
    const chars = new Array(6);
    let acc = obf30;
    for (let idx = 5; idx >= 0; idx -= 1) {
      chars[idx] = alphabet.charAt(acc & 31);
      acc = acc >>> 5;
    }
    const overlappingCode = `${chars.slice(0, 3).join('')}-${chars.slice(3, 6).join('')}`;
    const ovDec = Rules.decodeCodeToPlanes(overlappingCode);
    assert.equal(ovDec.ok, false, 'Valid-CRC overlapping 3-plane code must be rejected');
    assert.equal(ovDec.planes, null);
    assert.match(ovDec.error, /重叠/);
  }
});

// 7. 50 full simulated AI games + edge cases
test('50 full simulated AI games finish cleanly with valid moves and balanced difficulty', () => {
  const moveCounts = [];

  for (let game = 0; game < 50; game += 1) {
    const planes = Rules.generateRandomPlanes();
    const attackMap = {};
    let moves = 0;

    while (Rules.countDestroyedHeads(planes, attackMap) < 3) {
      const move = Rules.chooseAiAttack(attackMap);
      assert.ok(move && typeof move.row === 'number' && typeof move.col === 'number', `Game ${game} move ${moves} invalid`);
      const key = `${move.row},${move.col}`;
      assert.equal(Object.prototype.hasOwnProperty.call(attackMap, key), false, `AI repeated move ${key}`);

      const evalRes = Rules.evaluateAttack(planes, move.row, move.col, attackMap);
      assert.equal(evalRes.valid, true, `AI produced invalid attack: ${evalRes.reason}`);

      attackMap[key] = evalRes.result;
      moves += 1;
      assert.ok(moves <= 100, `AI exceeded 100 moves in game ${game}`);
    }

    assert.equal(Rules.countDestroyedHeads(planes, attackMap), 3);
    moveCounts.push(moves);
  }

  const minMoves = Math.min(...moveCounts);
  const maxMoves = Math.max(...moveCounts);
  const avgMoves = moveCounts.reduce((a, b) => a + b, 0) / moveCounts.length;
  console.log(`   AI 50-game stats: min=${minMoves}, avg=${avgMoves.toFixed(1)}, max=${maxMoves}`);
  assert.ok(avgMoves < 65, `Expected intelligent AI averaging well below random (~75), got ${avgMoves.toFixed(1)}`);

  // Edge case: 99 cells attacked -> must return the exact last remaining cell
  const almostFull = {};
  for (let r = 0; r < 10; r += 1) {
    for (let c = 0; c < 10; c += 1) {
      if (r === 7 && c === 3) continue;
      almostFull[`${r},${c}`] = 'MISS';
    }
  }
  assert.deepEqual(Rules.chooseAiAttack(almostFull), { row: 7, col: 3 });

  // Edge case: all 100 cells attacked -> null
  almostFull['7,3'] = 'MISS';
  assert.equal(Rules.chooseAiAttack(almostFull), null);

  // Edge case: null/empty attackMap -> valid move
  const firstMove = Rules.chooseAiAttack({});
  assert.ok(firstMove && firstMove.row >= 0 && firstMove.row < 10 && firstMove.col >= 0 && firstMove.col < 10);
});

// 8. Static classic-script & browser/Node compatibility check on shared/rules.js
test('shared/rules.js complies with classic script browser/Node rules', () => {
  const src = fs.readFileSync(rulesPath, 'utf8');
  const bannedPatterns = [
    /\?\./,
    /\?\?/,
    /\{\s*\.\.\./,
    /\.replaceAll\s*\(/,
    /\.at\s*\(/,
    /Object\.hasOwn\b/,
    /structuredClone\b/,
    /globalThis\b/,
    /\bimport\s+/,
    /\bexport\s+/,
    /\bfetch\s*\(/,
    /\blocalStorage\b/,
    /\bsessionStorage\b/,
    /\beval\s*\(/,
    /new\s+Function\b/,
    /https?:\/\//
  ];

  for (const pat of bannedPatterns) {
    assert.equal(pat.test(src), false, `Banned pattern found in rules.js: ${pat}`);
  }

  // Verify classic browser script execution attaches window.PlaneGame.Rules cleanly
  const sandbox = { window: {} };
  vm.runInNewContext(src, sandbox);
  assert.ok(sandbox.window.PlaneGame && sandbox.window.PlaneGame.Rules, 'window.PlaneGame.Rules missing');
  assert.equal(sandbox.window.PlaneGame.Rules.BOARD_SIZE, 10);
  const sample = sandbox.window.PlaneGame.Rules.generateRandomPlanes();
  const code = sandbox.window.PlaneGame.Rules.encodePlanesToCode(sample);
  assert.equal(sandbox.window.PlaneGame.Rules.decodeCodeToPlanes(code).ok, true);
});

if (process.exitCode && process.exitCode !== 0) {
  console.error(`\nTest suite failed.`);
} else {
  console.log(`\nAll ${passed} test suites passed!`);
}
