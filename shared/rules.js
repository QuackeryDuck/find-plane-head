(function () {
  'use strict';

  var BOARD_SIZE = 10;
  var PLANE_COUNT = 3;
  var DIRS = ['UP', 'DOWN', 'LEFT', 'RIGHT'];

  // Head is always index 0 at [0, 0]; indices 1..9 are body offsets [dr, dc].
  var PLANE_TEMPLATES = {
    UP: [
      [0, 0],
      [1, -2], [1, -1], [1, 0], [1, 1], [1, 2],
      [2, 0],
      [3, -1], [3, 0], [3, 1]
    ],
    DOWN: [
      [0, 0],
      [-1, -2], [-1, -1], [-1, 0], [-1, 1], [-1, 2],
      [-2, 0],
      [-3, -1], [-3, 0], [-3, 1]
    ],
    LEFT: [
      [0, 0],
      [-2, 1], [-1, 1], [0, 1], [1, 1], [2, 1],
      [0, 2],
      [-1, 3], [0, 3], [1, 3]
    ],
    RIGHT: [
      [0, 0],
      [-2, -1], [-1, -1], [0, -1], [1, -1], [2, -1],
      [0, -2],
      [-1, -3], [0, -3], [1, -3]
    ]
  };

  var ROTATE_NEXT = {
    UP: 'RIGHT',
    RIGHT: 'DOWN',
    DOWN: 'LEFT',
    LEFT: 'UP'
  };

  var CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  var CODE_VERSION = 1;
  var OBFUSCATION_MASK = 0x2B5E9A73; // 30-bit fixed mask
  var RANK_MIX_A = 479741;
  var RANK_MIX_A_INV = 580669;
  var RANK_MIX_B = 291731;

  var CELL_UNKNOWN = 0;
  var CELL_MISS = 1;
  var CELL_HIT = 2;
  var CELL_KILL = 3;

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function isInt(value) {
    return typeof value === 'number' && isFinite(value) && Math.floor(value) === value;
  }

  function isValidCoord(row, col) {
    return isInt(row) && isInt(col) && row >= 0 && row < BOARD_SIZE && col >= 0 && col < BOARD_SIZE;
  }

  function normalizePlaneInput(plane) {
    if (!plane || typeof plane !== 'object') {
      return null;
    }
    var row = isInt(plane.row) ? plane.row : (isInt(plane.headRow) ? plane.headRow : null);
    var col = isInt(plane.col) ? plane.col : (isInt(plane.headCol) ? plane.headCol : null);
    var dir = typeof plane.dir === 'string' && hasOwn(PLANE_TEMPLATES, plane.dir) ? plane.dir : null;
    if (row === null || col === null || dir === null) {
      return null;
    }
    return { row: row, col: col, dir: dir };
  }

  function clonePlane(plane) {
    return { row: plane.row, col: plane.col, dir: plane.dir };
  }

  function getPlaneCells(plane) {
    var norm = normalizePlaneInput(plane);
    if (!norm) {
      return [];
    }
    var template = PLANE_TEMPLATES[norm.dir];
    var cells = [];
    for (var i = 0; i < template.length; i += 1) {
      cells.push({
        row: norm.row + template[i][0],
        col: norm.col + template[i][1],
        isHead: i === 0
      });
    }
    return cells;
  }

  function isPlaneInBounds(plane) {
    var cells = getPlaneCells(plane);
    if (cells.length !== 10) {
      return false;
    }
    for (var i = 0; i < cells.length; i += 1) {
      if (!isValidCoord(cells[i].row, cells[i].col)) {
        return false;
      }
    }
    return true;
  }

  function rotateDir(dir) {
    if (typeof dir === 'string' && hasOwn(ROTATE_NEXT, dir)) {
      return ROTATE_NEXT[dir];
    }
    return 'UP';
  }

  // Precompute all 168 valid single-plane placements deterministically.
  var ALL_PLACEMENTS = [];
  var PLACEMENT_INDEX_MAP = {};

  (function buildAllPlacements() {
    for (var d = 0; d < DIRS.length; d += 1) {
      var dir = DIRS[d];
      for (var r = 0; r < BOARD_SIZE; r += 1) {
        for (var c = 0; c < BOARD_SIZE; c += 1) {
          var candidate = { row: r, col: c, dir: dir };
          if (isPlaneInBounds(candidate)) {
            var cells = getPlaneCells(candidate);
            var cellIndices = [];
            var m0 = 0;
            var m1 = 0;
            var m2 = 0;
            var m3 = 0;
            for (var k = 0; k < cells.length; k += 1) {
              var idx = cells[k].row * BOARD_SIZE + cells[k].col;
              cellIndices.push(idx);
              var bucket = Math.floor(idx / 25);
              var bit = 1 << (idx % 25);
              if (bucket === 0) {
                m0 |= bit;
              } else if (bucket === 1) {
                m1 |= bit;
              } else if (bucket === 2) {
                m2 |= bit;
              } else {
                m3 |= bit;
              }
            }
            var id = ALL_PLACEMENTS.length;
            var key = dir + ':' + r + ',' + c;
            ALL_PLACEMENTS.push({
              id: id,
              row: r,
              col: c,
              dir: dir,
              key: key,
              headIdx: r * BOARD_SIZE + c,
              cellIndices: cellIndices,
              m0: m0,
              m1: m1,
              m2: m2,
              m3: m3
            });
            PLACEMENT_INDEX_MAP[key] = id;
          }
        }
      }
    }
  })();

  var TOTAL_PLACEMENTS = ALL_PLACEMENTS.length; // 168
  var MAX_COMBINATIONS = (TOTAL_PLACEMENTS * (TOTAL_PLACEMENTS - 1) * (TOTAL_PLACEMENTS - 2)) / 6; // 776216

  function placementsOverlap(a, b) {
    return (
      (a.m0 & b.m0) !== 0 ||
      (a.m1 & b.m1) !== 0 ||
      (a.m2 & b.m2) !== 0 ||
      (a.m3 & b.m3) !== 0
    );
  }

  function getPlacementIndex(plane) {
    var norm = normalizePlaneInput(plane);
    if (!norm) {
      return -1;
    }
    var key = norm.dir + ':' + norm.row + ',' + norm.col;
    return hasOwn(PLACEMENT_INDEX_MAP, key) ? PLACEMENT_INDEX_MAP[key] : -1;
  }

  function validatePartialPlacement(planes) {
    if (!Array.isArray(planes)) {
      return {
        valid: false,
        reason: '飞机数据格式无效',
        conflicts: [],
        outOfBounds: [],
        conflictPlanes: []
      };
    }
    if (planes.length > PLANE_COUNT) {
      return {
        valid: false,
        reason: '最多只能摆放 3 架飞机',
        conflicts: [],
        outOfBounds: [],
        conflictPlanes: []
      };
    }

    var outOfBounds = [];
    var cellOwners = {};
    var cellOrder = [];

    for (var i = 0; i < planes.length; i += 1) {
      var cells = getPlaneCells(planes[i]);
      if (cells.length !== 10) {
        outOfBounds.push(i);
        continue;
      }
      var planeOob = false;
      for (var k = 0; k < cells.length; k += 1) {
        var r = cells[k].row;
        var c = cells[k].col;
        if (!isValidCoord(r, c)) {
          planeOob = true;
        } else {
          var key = r + ',' + c;
          if (!hasOwn(cellOwners, key)) {
            cellOwners[key] = [];
            cellOrder.push(key);
          }
          cellOwners[key].push(i);
        }
      }
      if (planeOob) {
        outOfBounds.push(i);
      }
    }

    var conflicts = [];
    var conflictPlaneSet = {};
    var conflictPlanes = [];

    for (var j = 0; j < cellOrder.length; j += 1) {
      var cellKey = cellOrder[j];
      var owners = cellOwners[cellKey];
      if (owners.length > 1) {
        conflicts.push(cellKey);
        for (var m = 0; m < owners.length; m += 1) {
          var pIdx = owners[m];
          if (!hasOwn(conflictPlaneSet, pIdx)) {
            conflictPlaneSet[pIdx] = true;
            conflictPlanes.push(pIdx);
          }
        }
      }
    }

    conflictPlanes.sort(function (a, b) {
      return a - b;
    });

    var valid = outOfBounds.length === 0 && conflicts.length === 0;
    var reason = '';
    if (outOfBounds.length > 0 && conflicts.length > 0) {
      reason = '存在越界与重叠的飞机';
    } else if (outOfBounds.length > 0) {
      reason = '有飞机超出棋盘边界';
    } else if (conflicts.length > 0) {
      reason = '飞机之间不可重叠';
    }

    return {
      valid: valid,
      reason: reason,
      conflicts: conflicts,
      outOfBounds: outOfBounds,
      conflictPlanes: conflictPlanes
    };
  }

  function validatePlacement(planes) {
    var partial = validatePartialPlacement(planes);
    if (!Array.isArray(planes)) {
      return partial;
    }
    if (planes.length !== PLANE_COUNT) {
      return {
        valid: false,
        reason: partial.valid ? '请先摆满 3 架飞机' : partial.reason,
        conflicts: partial.conflicts,
        outOfBounds: partial.outOfBounds,
        conflictPlanes: partial.conflictPlanes
      };
    }
    return partial;
  }

  function shuffledIndices(n) {
    var arr = [];
    for (var i = 0; i < n; i += 1) {
      arr.push(i);
    }
    for (var j = n - 1; j > 0; j -= 1) {
      var swapIdx = Math.floor(Math.random() * (j + 1));
      var tmp = arr[j];
      arr[j] = arr[swapIdx];
      arr[swapIdx] = tmp;
    }
    return arr;
  }

  function generateRandomPlanes() {
    var n = TOTAL_PLACEMENTS;

    // Phase 1: Uniform rejection sampling for mathematically unbiased layouts.
    for (var attempt = 0; attempt < 240; attempt += 1) {
      var i = Math.floor(Math.random() * n);
      var j = Math.floor(Math.random() * (n - 1));
      if (j >= i) {
        j += 1;
      }
      var p1 = ALL_PLACEMENTS[i];
      var p2 = ALL_PLACEMENTS[j];
      if (placementsOverlap(p1, p2)) {
        continue;
      }
      var k = Math.floor(Math.random() * (n - 2));
      var low = i < j ? i : j;
      var high = i < j ? j : i;
      if (k >= low) {
        k += 1;
      }
      if (k >= high) {
        k += 1;
      }
      var p3 = ALL_PLACEMENTS[k];
      if (!placementsOverlap(p1, p3) && !placementsOverlap(p2, p3)) {
        return [clonePlane(p1), clonePlane(p2), clonePlane(p3)];
      }
    }

    // Phase 2: Randomized constructive backtracking (guaranteed to succeed).
    var order1 = shuffledIndices(n);
    for (var a = 0; a < order1.length; a += 1) {
      var first = ALL_PLACEMENTS[order1[a]];
      var compat2 = [];
      for (var b = 0; b < n; b += 1) {
        if (!placementsOverlap(first, ALL_PLACEMENTS[b])) {
          compat2.push(b);
        }
      }
      var order2 = shuffledIndices(compat2.length);
      for (var c = 0; c < order2.length; c += 1) {
        var second = ALL_PLACEMENTS[compat2[order2[c]]];
        var compat3 = [];
        for (var d = 0; d < compat2.length; d += 1) {
          var cand = ALL_PLACEMENTS[compat2[d]];
          if (!placementsOverlap(second, cand)) {
            compat3.push(cand);
          }
        }
        if (compat3.length > 0) {
          var third = compat3[Math.floor(Math.random() * compat3.length)];
          return [clonePlane(first), clonePlane(second), clonePlane(third)];
        }
      }
    }

    // Phase 3: Deterministic valid fallback (unreachable in practice).
    return [
      { row: 0, col: 2, dir: 'UP' },
      { row: 0, col: 7, dir: 'UP' },
      { row: 9, col: 4, dir: 'DOWN' }
    ];
  }

  function readAttackResult(attackMap, key) {
    if (!attackMap || typeof attackMap !== 'object' || !hasOwn(attackMap, key)) {
      return null;
    }
    var val = attackMap[key];
    if (val === 'MISS' || val === 'HIT' || val === 'KILL') {
      return val;
    }
    if (val && typeof val === 'object') {
      if (val.result === 'MISS' || val.result === 'HIT' || val.result === 'KILL') {
        return val.result;
      }
    }
    return null;
  }

  function evaluateAttack(planes, row, col, attackMap) {
    if (!isValidCoord(row, col)) {
      return {
        valid: false,
        reason: '坐标超出棋盘范围',
        result: null,
        planeIndex: -1
      };
    }

    var key = row + ',' + col;
    if (readAttackResult(attackMap, key) !== null) {
      return {
        valid: false,
        reason: '该格已探索过',
        result: null,
        planeIndex: -1
      };
    }

    if (!Array.isArray(planes) || planes.length === 0) {
      return {
        valid: true,
        reason: '',
        result: 'MISS',
        planeIndex: -1
      };
    }

    // Check heads first (NO body coordinates are ever revealed or returned).
    var hitPlaneIndex = -1;
    for (var i = 0; i < planes.length; i += 1) {
      var cells = getPlaneCells(planes[i]);
      if (cells.length !== 10) {
        continue;
      }
      if (cells[0].row === row && cells[0].col === col) {
        return {
          valid: true,
          reason: '',
          result: 'KILL',
          planeIndex: i
        };
      }
      if (hitPlaneIndex === -1) {
        for (var k = 1; k < cells.length; k += 1) {
          if (cells[k].row === row && cells[k].col === col) {
            hitPlaneIndex = i;
            break;
          }
        }
      }
    }

    if (hitPlaneIndex !== -1) {
      return {
        valid: true,
        reason: '',
        result: 'HIT',
        planeIndex: hitPlaneIndex
      };
    }

    return {
      valid: true,
      reason: '',
      result: 'MISS',
      planeIndex: -1
    };
  }

  function countDestroyedHeads(planes, attackMap) {
    if (!Array.isArray(planes) || !attackMap || typeof attackMap !== 'object') {
      return 0;
    }
    var count = 0;
    for (var i = 0; i < planes.length; i += 1) {
      var norm = normalizePlaneInput(planes[i]);
      if (!norm) {
        continue;
      }
      var key = norm.row + ',' + norm.col;
      if (readAttackResult(attackMap, key) === 'KILL') {
        count += 1;
      }
    }
    return count;
  }

  function choose2(n) {
    return n < 2 ? 0 : (n * (n - 1)) / 2;
  }

  function choose3(n) {
    return n < 3 ? 0 : (n * (n - 1) * (n - 2)) / 6;
  }

  function rankTriple(i, j, k) {
    return i + choose2(j) + choose3(k);
  }

  function unrankTriple(rank) {
    var rem = rank;

    // Find largest k in [2 .. TOTAL_PLACEMENTS - 1] with C(k, 3) <= rem.
    var loK = 2;
    var hiK = TOTAL_PLACEMENTS - 1;
    while (loK < hiK) {
      var midK = Math.floor((loK + hiK + 1) / 2);
      if (choose3(midK) <= rem) {
        loK = midK;
      } else {
        hiK = midK - 1;
      }
    }
    var k = loK;
    rem -= choose3(k);

    // Find largest j in [1 .. k - 1] with C(j, 2) <= rem.
    var loJ = 1;
    var hiJ = k - 1;
    while (loJ < hiJ) {
      var midJ = Math.floor((loJ + hiJ + 1) / 2);
      if (choose2(midJ) <= rem) {
        loJ = midJ;
      } else {
        hiJ = midJ - 1;
      }
    }
    var j = loJ;
    var i = rem - choose2(j);

    return [i, j, k];
  }

  function computeCrc8(payload22) {
    var crc = 0xA5;
    var b0 = (payload22 >>> 16) & 0xFF;
    var b1 = (payload22 >>> 8) & 0xFF;
    var b2 = payload22 & 0xFF;
    var bytes = [b0, b1, b2];
    for (var i = 0; i < 3; i += 1) {
      crc ^= bytes[i];
      for (var bit = 0; bit < 8; bit += 1) {
        if ((crc & 0x80) !== 0) {
          crc = ((crc << 1) ^ 0x1D) & 0xFF;
        } else {
          crc = (crc << 1) & 0xFF;
        }
      }
    }
    return crc;
  }

  function mixRank(rank) {
    return (rank * RANK_MIX_A + RANK_MIX_B) % MAX_COMBINATIONS;
  }

  function unmixRank(mixed) {
    var diff = mixed - RANK_MIX_B;
    var norm = ((diff % MAX_COMBINATIONS) + MAX_COMBINATIONS) % MAX_COMBINATIONS;
    return (norm * RANK_MIX_A_INV) % MAX_COMBINATIONS;
  }

  function encodePlanesToCode(planes) {
    var validation = validatePlacement(planes);
    if (!validation.valid) {
      throw new Error('无效阵型，无法生成挑战码：' + validation.reason);
    }

    var indices = [];
    for (var p = 0; p < PLANE_COUNT; p += 1) {
      var id = getPlacementIndex(planes[p]);
      if (id < 0) {
        throw new Error('无效飞机坐标，无法生成挑战码');
      }
      indices.push(id);
    }
    indices.sort(function (a, b) {
      return a - b;
    });

    if (indices[0] === indices[1] || indices[1] === indices[2]) {
      throw new Error('存在重复飞机位置，无法生成挑战码');
    }

    var rank = rankTriple(indices[0], indices[1], indices[2]);
    var mixed = mixRank(rank);
    var payload22 = ((CODE_VERSION & 0x3) << 20) | (mixed & 0xFFFFF);
    var crc = computeCrc8(payload22);
    var raw30 = ((payload22 << 8) | (crc & 0xFF)) >>> 0;
    var obfuscated30 = (raw30 ^ OBFUSCATION_MASK) >>> 0;

    var chars = new Array(6);
    var acc = obfuscated30;
    for (var idx = 5; idx >= 0; idx -= 1) {
      chars[idx] = CODE_ALPHABET.charAt(acc & 31);
      acc = acc >>> 5;
    }

    return chars.slice(0, 3).join('') + '-' + chars.slice(3, 6).join('');
  }

  function decodeCodeToPlanes(rawCode) {
    if (typeof rawCode !== 'string') {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '请输入 6 位挑战码'
      };
    }

    var clean = rawCode.toUpperCase().replace(/[\s\-–—－]+/g, '');
    if (clean.length !== 6) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码需为 6 位字符（如 ABC-DEF）'
      };
    }

    var obfuscated30 = 0;
    for (var i = 0; i < 6; i += 1) {
      var digit = CODE_ALPHABET.indexOf(clean.charAt(i));
      if (digit < 0) {
        return {
          ok: false,
          planes: null,
          normalizedCode: '',
          error: '挑战码包含无效字符（不含 0/1/I/O）'
        };
      }
      obfuscated30 = ((obfuscated30 << 5) | digit) >>> 0;
    }

    var raw30 = (obfuscated30 ^ OBFUSCATION_MASK) >>> 0;
    var crc = raw30 & 0xFF;
    var payload22 = (raw30 >>> 8) & 0x3FFFFF;

    if (computeCrc8(payload22) !== crc) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码校验未通过，请核对后再试'
      };
    }

    var version = (payload22 >>> 20) & 0x3;
    var mixed = payload22 & 0xFFFFF;
    if (version !== CODE_VERSION || mixed >= MAX_COMBINATIONS) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码版本不受支持或内容无效'
      };
    }

    var rank = unmixRank(mixed);
    var triple = unrankTriple(rank);
    var p0 = ALL_PLACEMENTS[triple[0]];
    var p1 = ALL_PLACEMENTS[triple[1]];
    var p2 = ALL_PLACEMENTS[triple[2]];

    if (!p0 || !p1 || !p2) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码解码失败'
      };
    }

    if (placementsOverlap(p0, p1) || placementsOverlap(p0, p2) || placementsOverlap(p1, p2)) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码对应的阵型存在重叠，已拒绝'
      };
    }

    var planes = [clonePlane(p0), clonePlane(p1), clonePlane(p2)];
    var check = validatePlacement(planes);
    if (!check.valid) {
      return {
        ok: false,
        planes: null,
        normalizedCode: '',
        error: '挑战码阵型校验失败：' + check.reason
      };
    }

    return {
      ok: true,
      planes: planes,
      normalizedCode: clean.slice(0, 3) + '-' + clean.slice(3, 6),
      error: ''
    };
  }

  function chooseAiAttack(attackMap) {
    var totalCells = BOARD_SIZE * BOARD_SIZE;
    var cellState = new Array(totalCells);
    var unattacked = [];
    var hitCells = [];
    var killCells = [];

    for (var r = 0; r < BOARD_SIZE; r += 1) {
      for (var c = 0; c < BOARD_SIZE; c += 1) {
        var idx = r * BOARD_SIZE + c;
        var res = readAttackResult(attackMap, r + ',' + c);
        if (res === 'MISS') {
          cellState[idx] = CELL_MISS;
        } else if (res === 'HIT') {
          cellState[idx] = CELL_HIT;
          hitCells.push(idx);
        } else if (res === 'KILL') {
          cellState[idx] = CELL_KILL;
          killCells.push(idx);
        } else {
          cellState[idx] = CELL_UNKNOWN;
          unattacked.push(idx);
        }
      }
    }

    if (unattacked.length === 0) {
      return null;
    }

    // Filter all 168 placements by consistency with MISS / HIT / KILL observations.
    var alivePlacements = [];
    var killedByHead = {};

    for (var p = 0; p < TOTAL_PLACEMENTS; p += 1) {
      var pl = ALL_PLACEMENTS[p];
      var headState = cellState[pl.headIdx];

      // A placement's head cannot be an attacked non-KILL cell (MISS or HIT).
      if (headState === CELL_MISS || headState === CELL_HIT) {
        continue;
      }

      var consistent = true;
      var cells = pl.cellIndices;
      for (var k = 1; k < cells.length; k += 1) {
        var st = cellState[cells[k]];
        // No body cell can be MISS, nor overlap an already-KILLed head of another plane.
        if (st === CELL_MISS || st === CELL_KILL) {
          consistent = false;
          break;
        }
      }
      if (!consistent) {
        continue;
      }

      if (headState === CELL_KILL) {
        if (!hasOwn(killedByHead, pl.headIdx)) {
          killedByHead[pl.headIdx] = [];
        }
        killedByHead[pl.headIdx].push(pl);
      } else {
        alivePlacements.push(pl);
      }
    }

    // Identify cells forced to belong to already-KILLed planes (intersection of their valid orientations).
    var forcedDead = new Array(totalCells);
    var coveredByKilled = new Array(totalCells);
    for (var z = 0; z < totalCells; z += 1) {
      forcedDead[z] = 0;
      coveredByKilled[z] = 0;
    }

    for (var ki = 0; ki < killCells.length; ki += 1) {
      var kHead = killCells[ki];
      var cands = hasOwn(killedByHead, kHead) ? killedByHead[kHead] : [];
      if (cands.length === 0) {
        continue;
      }
      var cellCounts = {};
      for (var ci = 0; ci < cands.length; ci += 1) {
        var cCells = cands[ci].cellIndices;
        for (var cj = 0; cj < cCells.length; cj += 1) {
          var cellIdx = cCells[cj];
          coveredByKilled[cellIdx] = 1;
          cellCounts[cellIdx] = (cellCounts[cellIdx] || 0) + 1;
        }
      }
      for (var keyStr in cellCounts) {
        if (hasOwn(cellCounts, keyStr) && cellCounts[keyStr] === cands.length) {
          forcedDead[Number(keyStr)] = 1;
        }
      }
    }

    // Exclude alive placements that overlap any forced-dead cell (only if some alive placements remain).
    if (alivePlacements.length > 0 && killCells.length > 0) {
      var filteredAlive = [];
      for (var ai = 0; ai < alivePlacements.length; ai += 1) {
        var apl = alivePlacements[ai];
        var hitsForced = false;
        for (var ak = 0; ak < apl.cellIndices.length; ak += 1) {
          if (forcedDead[apl.cellIndices[ak]] === 1) {
            hitsForced = true;
            break;
          }
        }
        if (!hitsForced) {
          filteredAlive.push(apl);
        }
      }
      if (filteredAlive.length > 0) {
        alivePlacements = filteredAlive;
      }
    }

    // Weight unexplained HIT cells: 0 if forced dead, 1.0 if impossible for any killed plane, 0.35 if ambiguous.
    var hitWeight = new Array(totalCells);
    for (var hw = 0; hw < totalCells; hw += 1) {
      hitWeight[hw] = 0;
    }
    for (var hi = 0; hi < hitCells.length; hi += 1) {
      var hIdx = hitCells[hi];
      if (forcedDead[hIdx] === 1) {
        hitWeight[hIdx] = 0;
      } else if (coveredByKilled[hIdx] === 0) {
        hitWeight[hIdx] = 1.0;
      } else {
        hitWeight[hIdx] = 0.35;
      }
    }

    // Score unattacked cells using weighted head/body probability + strong hunt boost around unexplained HITs.
    var scores = new Array(totalCells);
    for (var s = 0; s < totalCells; s += 1) {
      scores[s] = 0;
    }

    var hasUnexplainedHit = false;
    for (var pi = 0; pi < alivePlacements.length; pi += 1) {
      var alivePl = alivePlacements[pi];
      var pCells = alivePl.cellIndices;
      var hitBonus = 0;
      for (var bk = 1; bk < pCells.length; bk += 1) {
        var bCell = pCells[bk];
        if (cellState[bCell] === CELL_HIT) {
          hitBonus += hitWeight[bCell];
        }
      }

      var weight = 1.0;
      if (hitBonus > 0) {
        hasUnexplainedHit = true;
        weight = 1.0 + hitBonus * 5.0 + hitBonus * hitBonus * 1.5;
      }

      // Balance head focus and body exploration so AI feels like a clever human opponent.
      scores[alivePl.headIdx] += weight * 1.5;

      for (var uk = 1; uk < pCells.length; uk += 1) {
        var uCell = pCells[uk];
        if (cellState[uCell] === CELL_UNKNOWN) {
          scores[uCell] += weight * 0.85;
        }
      }
    }

    // Local hunt boost adjacent to unexplained HIT cells (also helps if alivePlacements is empty).
    var deltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
    for (var nh = 0; nh < hitCells.length; nh += 1) {
      var hc = hitCells[nh];
      var w = hitWeight[hc];
      if (w <= 0) {
        continue;
      }
      var hr = Math.floor(hc / BOARD_SIZE);
      var hcol = hc % BOARD_SIZE;
      for (var di = 0; di < deltas.length; di += 1) {
        var nr = hr + deltas[di][0];
        var nc = hcol + deltas[di][1];
        if (isValidCoord(nr, nc)) {
          var nIdx = nr * BOARD_SIZE + nc;
          if (cellState[nIdx] === CELL_UNKNOWN) {
            scores[nIdx] += w * 1.8;
          }
        }
      }
    }

    // Find best-scoring unattacked cells and pick among top band with small tie-break randomness.
    var maxScore = -1;
    for (var ui = 0; ui < unattacked.length; ui += 1) {
      var cellI = unattacked[ui];
      if (scores[cellI] > maxScore) {
        maxScore = scores[cellI];
      }
    }

    if (maxScore <= 0) {
      var fallbackIdx = unattacked[0];
      return {
        row: Math.floor(fallbackIdx / BOARD_SIZE),
        col: fallbackIdx % BOARD_SIZE
      };
    }

    var bandRatio = hasUnexplainedHit ? 0.80 : 0.72;
    var maxPool = hasUnexplainedHit ? 6 : 12;
    var threshold = maxScore * bandRatio;
    var topCandidates = [];
    for (var ti = 0; ti < unattacked.length; ti += 1) {
      var uIdx = unattacked[ti];
      if (scores[uIdx] >= threshold) {
        topCandidates.push(uIdx);
      }
    }

    // Sort top candidates descending and cap tie-break randomness pool.
    topCandidates.sort(function (a, b) {
      return scores[b] - scores[a];
    });
    if (topCandidates.length > maxPool) {
      topCandidates = topCandidates.slice(0, maxPool);
    }

    var chosenIdx = topCandidates[Math.floor(Math.random() * topCandidates.length)];
    return {
      row: Math.floor(chosenIdx / BOARD_SIZE),
      col: chosenIdx % BOARD_SIZE
    };
  }

  var Rules = {
    BOARD_SIZE: BOARD_SIZE,
    PLANE_COUNT: PLANE_COUNT,
    DIRS: DIRS.slice(),
    PLANE_TEMPLATES: PLANE_TEMPLATES,
    getPlaneCells: getPlaneCells,
    isPlaneInBounds: isPlaneInBounds,
    rotateDir: rotateDir,
    validatePartialPlacement: validatePartialPlacement,
    validatePlacement: validatePlacement,
    generateRandomPlanes: generateRandomPlanes,
    evaluateAttack: evaluateAttack,
    countDestroyedHeads: countDestroyedHeads,
    encodePlanesToCode: encodePlanesToCode,
    decodeCodeToPlanes: decodeCodeToPlanes,
    chooseAiAttack: chooseAiAttack
  };

  if (typeof window !== 'undefined') {
    window.PlaneGame = window.PlaneGame || {};
    window.PlaneGame.Rules = Rules;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = Rules;
  }
})();
