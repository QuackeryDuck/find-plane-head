'use strict';

const crypto = require('node:crypto');
const DefaultRules = require('../shared/rules.js');

const ROOM_CODE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const ROOM_CODE_LENGTH = 6;

const DEFAULT_PLACE_TIMEOUT_MS = 60000; // 1 minute
const DEFAULT_TURN_TIMEOUT_MS = 60000; // 1 minute
const DEFAULT_RECONNECT_GRACE_MS = 60000; // 1 minute
const DEFAULT_ROOM_IDLE_TTL_MS = 600000; // 10 minutes
const DEFAULT_CHAT_COOLDOWN_MS = 400; // gentle anti-spam cooldown
const MAX_NICKNAME_LENGTH = 12; // Unicode code points
const MAX_CHAT_LENGTH = 50; // Unicode code points
const MAX_CHAT_HISTORY = 50;

const CHAT_STICKERS = Object.freeze({
  hello: '你好',
  nani: '纳尼',
  smug: '得意',
  sad: '伤心',
  shy: '害羞',
  think: '思考',
  angry: '生气'
});

function normalizeRoomCode(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  return raw.trim().toUpperCase().replace(/[\s\-–—－]+/g, '');
}

function isValidRoomCode(code) {
  return typeof code === 'string' && /^[A-Z0-9]{6}$/.test(code);
}

function normalizeNickname(raw) {
  if (typeof raw !== 'string') {
    return '';
  }
  const collapsed = raw.trim().replace(/\s+/g, ' ');
  if (!collapsed) {
    return '';
  }
  const chars = Array.from(collapsed);
  return chars.length > MAX_NICKNAME_LENGTH
    ? chars.slice(0, MAX_NICKNAME_LENGTH).join('').trim()
    : collapsed;
}

function clonePlanes(planes) {
  if (!Array.isArray(planes)) {
    return [];
  }
  return planes.map((p) => ({
    row: typeof p.row === 'number' ? p.row : p.headRow,
    col: typeof p.col === 'number' ? p.col : p.headCol,
    dir: p.dir
  }));
}

function createEmptyStats() {
  return {
    shots: 0,
    hits: 0,
    kills: 0,
    timeouts: 0
  };
}

class RoomManager {
  constructor(options = {}) {
    this.rules = options.rules || DefaultRules;
    this.placeTimeoutMs = options.placeTimeoutMs !== undefined
      ? options.placeTimeoutMs
      : DEFAULT_PLACE_TIMEOUT_MS;
    this.turnTimeoutMs = options.turnTimeoutMs !== undefined
      ? options.turnTimeoutMs
      : DEFAULT_TURN_TIMEOUT_MS;
    this.reconnectGraceMs = options.reconnectGraceMs !== undefined
      ? options.reconnectGraceMs
      : DEFAULT_RECONNECT_GRACE_MS;
    this.roomIdleTtlMs = options.roomIdleTtlMs !== undefined
      ? options.roomIdleTtlMs
      : DEFAULT_ROOM_IDLE_TTL_MS;
    this.chatCooldownMs = options.chatCooldownMs !== undefined
      ? options.chatCooldownMs
      : DEFAULT_CHAT_COOLDOWN_MS;

    this.rooms = new Map();
    this.socketIndex = new Map(); // ws -> { roomCode, playerId }
  }

  getRoomCount() {
    return this.rooms.size;
  }

  getRoom(roomCode) {
    const code = normalizeRoomCode(roomCode);
    return this.rooms.get(code) || null;
  }

  handleMessage(ws, rawMessage) {
    let parsed;
    try {
      const text = Buffer.isBuffer(rawMessage) ? rawMessage.toString('utf8') : String(rawMessage);
      parsed = JSON.parse(text);
    } catch (_) {
      this._sendError(ws, 'BAD_JSON', '消息不是合法的 JSON 格式');
      return;
    }

    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      this._sendError(ws, 'BAD_MESSAGE', '消息缺少有效的 type 字段');
      return;
    }

    const type = parsed.type;
    const payload = (parsed.payload && typeof parsed.payload === 'object' && !Array.isArray(parsed.payload))
      ? parsed.payload
      : {};

    switch (type) {
      case 'ping':
        this._handlePing(ws);
        break;
      case 'create_room':
        this._handleCreateRoom(ws, payload);
        break;
      case 'join_room':
        this._handleJoinRoom(ws, payload);
        break;
      case 'join_or_create':
        this._handleJoinOrCreate(ws, payload);
        break;
      case 'reconnect':
        this._handleReconnect(ws, payload);
        break;
      case 'submit_planes':
        this._handleSubmitPlanes(ws, payload);
        break;
      case 'attack':
        this._handleAttack(ws, payload);
        break;
      case 'rematch':
        this._handleRematch(ws);
        break;
      case 'leave_room':
        this._handleLeaveRoom(ws);
        break;
      case 'chat_send':
        this._handleChatSend(ws, payload);
        break;
      default:
        this._sendError(ws, 'UNKNOWN_TYPE', `未知的消息类型: ${type}`);
        break;
    }
  }

  handleDisconnect(ws) {
    const ref = this.socketIndex.get(ws);
    if (!ref) {
      return;
    }
    this.socketIndex.delete(ws);

    const room = this.rooms.get(ref.roomCode);
    if (!room) {
      return;
    }

    const player = this._getPlayer(room, ref.playerId);
    if (!player || player.ws !== ws) {
      return;
    }

    player.ws = null;
    player.online = false;
    player.disconnectedAt = Date.now();

    const opponent = this._getOpponent(room, player.id);
    if (opponent && opponent.ws && !opponent.left) {
      this._send(opponent.ws, 'peer_status', {
        playerId: player.id,
        online: false
      });
    }

    this._clearPlayerReconnectTimer(player);
    player.reconnectTimer = setTimeout(() => {
      this._onReconnectGraceExpired(room.code, player.id);
    }, this.reconnectGraceMs);
    if (player.reconnectTimer.unref) {
      player.reconnectTimer.unref();
    }
  }

  dispose() {
    for (const room of this.rooms.values()) {
      this._clearRoomTimers(room);
    }
    this.rooms.clear();
    this.socketIndex.clear();
  }

  _handlePing(ws) {
    const ctx = this._getSocketContext(ws);
    if (ctx) {
      this._touchRoom(ctx.room);
    }
    this._send(ws, 'pong', { serverNow: Date.now() });
  }

  _handleCreateRoom(ws, payload) {
    const nickname = normalizeNickname(payload.nickname);
    if (!nickname) {
      this._sendError(ws, 'NICKNAME_REQUIRED', '请先填写你的称呼');
      return;
    }

    let code = '';
    if (payload.roomCode !== undefined && payload.roomCode !== null && String(payload.roomCode).trim() !== '') {
      code = normalizeRoomCode(String(payload.roomCode));
      if (!isValidRoomCode(code)) {
        this._sendError(ws, 'INVALID_ROOM_CODE', '房间码需为 6 位字母或数字');
        return;
      }
      if (this.rooms.has(code)) {
        this._sendError(ws, 'ROOM_EXISTS', '该房间码已存在，请直接加入或更换房间码');
        return;
      }
    } else {
      code = this._generateUniqueRoomCode();
      if (!code) {
        this._sendError(ws, 'SERVER_BUSY', '暂时无法生成可用房间码，请稍后重试');
        return;
      }
    }

    this._detachSocketFromAnyRoom(ws);

    const room = this._createRoomRecord(code);
    const player = this._createPlayerRecord(0, nickname);
    room.players.push(player);
    this.rooms.set(code, room);

    this._attachSocket(ws, room, player);
    this._touchRoom(room);

    this._send(ws, 'room_joined', {
      roomCode: room.code,
      playerId: player.id,
      playerToken: player.token,
      seat: player.seat,
      nickname: player.nickname
    });
    this._sendRoomState(room, player);
  }

  _handleJoinRoom(ws, payload) {
    const code = normalizeRoomCode(payload.roomCode);
    if (!isValidRoomCode(code)) {
      this._sendError(ws, 'INVALID_ROOM_CODE', '请输入 6 位字母或数字房间码');
      return;
    }

    const nickname = normalizeNickname(payload.nickname);
    if (!nickname) {
      this._sendError(ws, 'NICKNAME_REQUIRED', '请先填写你的称呼');
      return;
    }

    const room = this.rooms.get(code);
    if (!room) {
      this._sendError(ws, 'ROOM_NOT_FOUND', '房间不存在，请核对房间码');
      return;
    }

    this._joinExistingRoom(ws, room, nickname);
  }

  _handleJoinOrCreate(ws, payload) {
    const code = normalizeRoomCode(payload.roomCode);
    if (!isValidRoomCode(code)) {
      this._sendError(ws, 'INVALID_ROOM_CODE', '请输入 6 位字母或数字房间码');
      return;
    }

    const nickname = normalizeNickname(payload.nickname);
    if (!nickname) {
      this._sendError(ws, 'NICKNAME_REQUIRED', '请先填写你的称呼');
      return;
    }

    const existing = this.rooms.get(code);
    if (!existing) {
      this._handleCreateRoom(ws, { roomCode: code, nickname });
      return;
    }

    this._joinExistingRoom(ws, existing, nickname);
  }

  _joinExistingRoom(ws, room, nickname) {
    const currentCtx = this._getSocketContext(ws);
    if (currentCtx && currentCtx.room === room) {
      this._sendError(ws, 'ALREADY_IN_ROOM', '你已经在该房间中');
      return;
    }

    if (room.players.length >= 2) {
      this._sendError(ws, 'ROOM_FULL', '该房间已满员');
      return;
    }

    if (room.status !== 'WAITING') {
      this._sendError(ws, 'ROOM_ALREADY_STARTED', '该房间已经开始对局');
      return;
    }

    const normalizedCandidate = nickname.trim().toLowerCase();
    const hasDuplicateNickname = room.players.some(
      (p) => !p.left && p.nickname.trim().toLowerCase() === normalizedCandidate
    );
    if (hasDuplicateNickname) {
      this._sendError(ws, 'DUPLICATE_NICKNAME', '房间内已有相同称呼的玩家，请换一个称呼');
      return;
    }

    this._detachSocketFromAnyRoom(ws);

    const player = this._createPlayerRecord(1, nickname);
    room.players.push(player);
    this._attachSocket(ws, room, player);
    this._touchRoom(room);

    this._send(ws, 'room_joined', {
      roomCode: room.code,
      playerId: player.id,
      playerToken: player.token,
      seat: player.seat,
      nickname: player.nickname
    });

    this._startPlacingPhase(room);
  }

  _handleReconnect(ws, payload) {
    const code = normalizeRoomCode(payload.roomCode);
    const token = typeof payload.playerToken === 'string' ? payload.playerToken.trim() : '';

    if (!isValidRoomCode(code) || !token) {
      this._sendError(ws, 'RECONNECT_FAILED', '缺少有效的房间码或身份凭证');
      return;
    }

    const room = this.rooms.get(code);
    if (!room) {
      this._sendError(ws, 'RECONNECT_FAILED', '房间已不存在或已过期');
      return;
    }

    const player = room.players.find((p) => p.token === token && !p.left);
    if (!player) {
      this._sendError(ws, 'RECONNECT_FAILED', '身份凭证无效或已离开房间');
      return;
    }

    this._detachSocketFromAnyRoom(ws, { skipIfSame: { room, player } });
    this._attachSocket(ws, room, player);
    this._touchRoom(room);

    this._send(ws, 'room_joined', {
      roomCode: room.code,
      playerId: player.id,
      playerToken: player.token,
      seat: player.seat,
      nickname: player.nickname
    });
    this._sendRoomState(room, player);

    const opponent = this._getOpponent(room, player.id);
    if (opponent && opponent.ws && !opponent.left) {
      this._send(opponent.ws, 'peer_status', {
        playerId: player.id,
        online: true
      });
    }
  }

  _handleSubmitPlanes(ws, payload) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      this._sendError(ws, 'NOT_IN_ROOM', '你当前不在任何房间中');
      return;
    }
    const { room, player } = ctx;

    if (room.status !== 'PLACING') {
      this._sendError(ws, 'INVALID_PHASE', '当前不在布阵阶段');
      return;
    }

    if (player.ready) {
      this._sendError(ws, 'ALREADY_READY', '你已完成布阵，正在等待对手');
      return;
    }

    const check = this.rules.validatePlacement(payload.planes);
    if (!check || !check.valid) {
      this._sendError(ws, 'INVALID_PLACEMENT', (check && check.reason) || '飞机阵型不合法');
      return;
    }

    player.planes = clonePlanes(payload.planes);
    player.ready = true;
    player.autoPlaced = false;
    this._touchRoom(room);

    this._broadcast(room, 'player_ready', {
      playerId: player.id,
      autoPlaced: false
    });

    if (room.players.length === 2 && room.players.every((p) => p.ready)) {
      this._startPlayingPhase(room);
    }
  }

  _handleAttack(ws, payload) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      this._sendError(ws, 'NOT_IN_ROOM', '你当前不在任何房间中');
      return;
    }
    const { room, player } = ctx;

    if (room.status !== 'PLAYING') {
      this._sendError(ws, 'INVALID_PHASE', '当前不在对战阶段');
      return;
    }

    if (room.turn !== player.id) {
      this._sendError(ws, 'NOT_YOUR_TURN', '现在是对方回合，请等待');
      return;
    }

    const opponent = this._getOpponent(room, player.id);
    if (!opponent || !Array.isArray(opponent.planes)) {
      this._sendError(ws, 'INVALID_STATE', '对局状态异常');
      return;
    }

    const row = payload.row;
    const col = payload.col;
    const evalRes = this.rules.evaluateAttack(opponent.planes, row, col, player.attacks);
    if (!evalRes || !evalRes.valid) {
      this._sendError(ws, 'INVALID_ATTACK', (evalRes && evalRes.reason) || '无效的攻击坐标');
      return;
    }

    this._clearTurnTimer(room);
    this._touchRoom(room);

    const key = `${row},${col}`;
    player.attacks[key] = evalRes.result;
    player.stats.shots += 1;
    if (evalRes.result === 'HIT' || evalRes.result === 'KILL') {
      player.stats.hits += 1;
    }
    if (evalRes.result === 'KILL') {
      player.stats.kills += 1;
    }

    const destroyedCount = this.rules.countDestroyedHeads(opponent.planes, player.attacks);
    const opponentDestroyed = this.rules.countDestroyedHeads(player.planes, opponent.attacks);
    const attackerRemain = Math.max(0, this.rules.PLANE_COUNT - opponentDestroyed);
    const defenderRemain = Math.max(0, this.rules.PLANE_COUNT - destroyedCount);

    const remainPlanes = {
      [player.id]: attackerRemain,
      [opponent.id]: defenderRemain
    };

    const isWin = destroyedCount >= this.rules.PLANE_COUNT;
    const now = Date.now();
    const nextTurn = isWin ? null : opponent.id;
    const turnEndsAt = isWin ? null : now + this.turnTimeoutMs;

    if (!isWin) {
      room.turn = opponent.id;
      room.turnEndsAt = turnEndsAt;
      room.turnTimer = setTimeout(() => {
        this._onTurnTimeout(room.code);
      }, this.turnTimeoutMs);
    } else {
      room.status = 'FINISHED';
      room.turn = null;
      room.turnEndsAt = null;
      room.phaseEndsAt = null;
      room.winnerId = player.id;
      room.winReason = 'ALL_DESTROYED';
      room.rematchVotes = [];
    }

    const stats = this._buildStats(room);

    for (const recipient of room.players) {
      if (!recipient.ws) {
        continue;
      }
      const other = this._getOpponent(room, recipient.id);
      this._send(recipient.ws, 'attack_result', {
        attackerId: player.id,
        row,
        col,
        result: evalRes.result,
        destroyedCount,
        remainPlanes,
        myRemain: remainPlanes[recipient.id],
        enemyRemain: other ? remainPlanes[other.id] : this.rules.PLANE_COUNT,
        nextTurn,
        turnEndsAt,
        turnDurationMs: this.turnTimeoutMs,
        serverNow: now,
        stats
      });
    }

    if (isWin) {
      this._broadcast(room, 'game_over', {
        winnerId: room.winnerId,
        reason: room.winReason,
        allPlanes: this._buildAllPlanes(room),
        attacks: this._buildAllAttacks(room),
        stats,
        serverNow: now
      });
    }
  }

  _handleRematch(ws) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      this._sendError(ws, 'NOT_IN_ROOM', '你当前不在任何房间中');
      return;
    }
    const { room, player } = ctx;

    if (room.status !== 'FINISHED') {
      this._sendError(ws, 'INVALID_PHASE', '对局尚未结束，暂不可再来一局');
      return;
    }

    const opponent = this._getOpponent(room, player.id);
    if (!opponent || opponent.left) {
      this._sendError(ws, 'OPPONENT_LEFT', '对方已离开房间，无法再来一局');
      return;
    }

    this._touchRoom(room);

    if (!room.rematchVotes.includes(player.id)) {
      room.rematchVotes.push(player.id);
    }

    this._broadcast(room, 'rematch_status', {
      votes: room.rematchVotes.slice()
    });

    if (room.rematchVotes.length >= 2) {
      for (const p of room.players) {
        p.planes = null;
        p.ready = false;
        p.autoPlaced = false;
        p.attacks = {};
        p.stats = createEmptyStats();
      }
      room.matchNumber += 1;
      room.winnerId = null;
      room.winReason = null;
      room.rematchVotes = [];

      this._startPlacingPhase(room);
    }
  }

  _handleLeaveRoom(ws) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      this._send(ws, 'room_left', { roomCode: null });
      return;
    }
    const { room, player } = ctx;
    this._leaveRoomInternal(room, player, ws);
    this._send(ws, 'room_left', { roomCode: room.code });
  }

  _handleChatSend(ws, payload) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      this._sendError(ws, 'NOT_IN_ROOM', '你当前不在任何房间中');
      return;
    }
    const { room, player } = ctx;

    const hasStickerField = Object.prototype.hasOwnProperty.call(payload, 'stickerId')
      && payload.stickerId !== undefined
      && payload.stickerId !== null;

    if (hasStickerField) {
      const stickerId = typeof payload.stickerId === 'string' ? payload.stickerId.trim() : '';
      if (!stickerId || !Object.prototype.hasOwnProperty.call(CHAT_STICKERS, stickerId)) {
        this._sendError(ws, 'INVALID_STICKER', '无效的表情包');
        return;
      }

      const now = Date.now();
      if (this.chatCooldownMs > 0 && player.lastChatAt > 0 && (now - player.lastChatAt) < this.chatCooldownMs) {
        this._sendError(ws, 'CHAT_RATE_LIMIT', '发送太快了，请稍候');
        return;
      }

      player.lastChatAt = now;
      this._touchRoom(room);

      room.chatSeq += 1;
      const stickerLabel = CHAT_STICKERS[stickerId];
      const chatMessage = {
        id: `msg-${room.chatSeq}`,
        kind: 'sticker',
        senderId: player.id,
        senderNickname: player.nickname,
        stickerId,
        stickerLabel,
        text: `[${stickerLabel}]`,
        sentAt: now
      };

      room.chatHistory.push(chatMessage);
      if (room.chatHistory.length > MAX_CHAT_HISTORY) {
        room.chatHistory.splice(0, room.chatHistory.length - MAX_CHAT_HISTORY);
      }

      this._broadcast(room, 'chat_message', chatMessage);
      return;
    }

    const rawText = (payload.text === undefined || payload.text === null)
      ? ''
      : String(payload.text);
    const text = rawText.replace(/\r?\n/g, ' ').trim();

    if (text.length === 0) {
      this._sendError(ws, 'CHAT_EMPTY', '消息不能为空');
      return;
    }

    if (Array.from(text).length > MAX_CHAT_LENGTH) {
      this._sendError(ws, 'CHAT_TOO_LONG', '单条消息不能超过50字');
      return;
    }

    const now = Date.now();
    if (this.chatCooldownMs > 0 && player.lastChatAt > 0 && (now - player.lastChatAt) < this.chatCooldownMs) {
      this._sendError(ws, 'CHAT_RATE_LIMIT', '发送太快了，请稍候');
      return;
    }

    player.lastChatAt = now;
    this._touchRoom(room);

    room.chatSeq += 1;
    const chatMessage = {
      id: `msg-${room.chatSeq}`,
      kind: 'text',
      senderId: player.id,
      senderNickname: player.nickname,
      text,
      sentAt: now
    };

    room.chatHistory.push(chatMessage);
    if (room.chatHistory.length > MAX_CHAT_HISTORY) {
      room.chatHistory.splice(0, room.chatHistory.length - MAX_CHAT_HISTORY);
    }

    this._broadcast(room, 'chat_message', chatMessage);
  }

  _leaveRoomInternal(room, player, wsToRemove) {
    if (wsToRemove) {
      this.socketIndex.delete(wsToRemove);
    } else if (player.ws) {
      this.socketIndex.delete(player.ws);
    }

    this._clearPlayerReconnectTimer(player);
    player.ws = null;
    player.online = false;
    player.left = true;

    const opponent = this._getOpponent(room, player.id);
    if (!opponent || opponent.left) {
      this._destroyRoom(room.code);
      return;
    }

    if (opponent.ws) {
      this._send(opponent.ws, 'peer_status', {
        playerId: player.id,
        online: false,
        left: true
      });
    }

    if (room.status === 'WAITING') {
      this._destroyRoom(room.code);
      return;
    }

    if (room.status === 'PLACING' || room.status === 'PLAYING') {
      this._finishByForfeit(room, opponent.id, 'OPPONENT_LEFT');
    }
  }

  _startPlacingPhase(room) {
    this._clearPhaseTimer(room);
    this._clearTurnTimer(room);

    const now = Date.now();
    room.status = 'PLACING';
    room.phaseEndsAt = now + this.placeTimeoutMs;
    room.turnEndsAt = null;
    room.turn = null;

    room.phaseTimer = setTimeout(() => {
      this._onPlacementTimeout(room.code);
    }, this.placeTimeoutMs);

    for (const p of room.players) {
      this._sendRoomState(room, p);
    }
  }

  _onPlacementTimeout(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.status !== 'PLACING') {
      return;
    }
    room.phaseTimer = null;

    for (const player of room.players) {
      if (!player.ready) {
        player.planes = clonePlanes(this.rules.generateRandomPlanes());
        player.ready = true;
        player.autoPlaced = true;

        if (player.ws) {
          this._send(player.ws, 'auto_placed', {
            playerId: player.id,
            planes: clonePlanes(player.planes)
          });
        }

        this._broadcast(room, 'player_ready', {
          playerId: player.id,
          autoPlaced: true
        });
      }
    }

    this._startPlayingPhase(room);
  }

  _startPlayingPhase(room) {
    this._clearPhaseTimer(room);
    this._clearTurnTimer(room);

    if (room.players.length < 2) {
      return;
    }

    let firstTurn;
    if (room.lastFirstTurn === null) {
      firstTurn = room.players[crypto.randomInt(2)].id;
    } else {
      firstTurn = room.lastFirstTurn === room.players[0].id
        ? room.players[1].id
        : room.players[0].id;
    }
    room.lastFirstTurn = firstTurn;

    const now = Date.now();
    room.status = 'PLAYING';
    room.phaseEndsAt = null;
    room.turn = firstTurn;
    room.turnEndsAt = now + this.turnTimeoutMs;

    room.turnTimer = setTimeout(() => {
      this._onTurnTimeout(room.code);
    }, this.turnTimeoutMs);

    for (const player of room.players) {
      if (!player.ws) {
        continue;
      }
      this._send(player.ws, 'game_start', {
        firstTurn,
        turnEndsAt: room.turnEndsAt,
        turnDurationMs: this.turnTimeoutMs,
        serverNow: now,
        myPlanes: clonePlanes(player.planes),
        autoPlaced: Boolean(player.autoPlaced)
      });
    }
  }

  _onTurnTimeout(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room || room.status !== 'PLAYING') {
      return;
    }
    room.turnTimer = null;

    const skippedPlayerId = room.turn;
    const skippedPlayer = this._getPlayer(room, skippedPlayerId);
    const nextPlayer = this._getOpponent(room, skippedPlayerId);

    if (!nextPlayer) {
      return;
    }

    if (skippedPlayer) {
      skippedPlayer.stats.timeouts += 1;
    }

    const now = Date.now();
    room.turn = nextPlayer.id;
    room.turnEndsAt = now + this.turnTimeoutMs;

    room.turnTimer = setTimeout(() => {
      this._onTurnTimeout(room.code);
    }, this.turnTimeoutMs);

    this._broadcast(room, 'turn_timeout', {
      skippedPlayerId,
      nextTurn: room.turn,
      turnEndsAt: room.turnEndsAt,
      turnDurationMs: this.turnTimeoutMs,
      serverNow: now
    });
  }

  _onReconnectGraceExpired(roomCode, playerId) {
    const room = this.rooms.get(roomCode);
    if (!room) {
      return;
    }
    const player = this._getPlayer(room, playerId);
    if (!player || player.online) {
      return;
    }
    player.reconnectTimer = null;

    const opponent = this._getOpponent(room, player.id);
    if (!opponent || !opponent.online || opponent.left) {
      this._destroyRoom(room.code);
      return;
    }

    if (room.status === 'PLACING' || room.status === 'PLAYING') {
      this._finishByForfeit(room, opponent.id, 'OPPONENT_DISCONNECTED');
    }
  }

  _finishByForfeit(room, winnerId, reason) {
    this._clearPhaseTimer(room);
    this._clearTurnTimer(room);

    const now = Date.now();
    room.status = 'FINISHED';
    room.turn = null;
    room.turnEndsAt = null;
    room.phaseEndsAt = null;
    room.winnerId = winnerId;
    room.winReason = reason;
    room.rematchVotes = [];

    this._broadcast(room, 'game_over', {
      winnerId,
      reason,
      allPlanes: this._buildAllPlanes(room),
      attacks: this._buildAllAttacks(room),
      stats: this._buildStats(room),
      serverNow: now
    });
  }

  _buildRoomState(room, player) {
    const opponent = this._getOpponent(room, player.id);
    const myPlanes = player.planes ? clonePlanes(player.planes) : [];
    const myAttacks = { ...player.attacks };
    const enemyAttacks = opponent ? { ...opponent.attacks } : {};

    const myDestroyed = player.planes && opponent
      ? this.rules.countDestroyedHeads(player.planes, opponent.attacks)
      : 0;
    const enemyDestroyed = opponent && opponent.planes
      ? this.rules.countDestroyedHeads(opponent.planes, player.attacks)
      : 0;

    const snapshot = {
      roomCode: room.code,
      status: room.status,
      serverNow: Date.now(),
      phaseEndsAt: room.phaseEndsAt,
      phaseDurationMs: this.placeTimeoutMs,
      turnEndsAt: room.turnEndsAt,
      turnDurationMs: this.turnTimeoutMs,
      turn: room.turn,
      myPlayerId: player.id,
      players: room.players.map((p) => ({
        id: p.id,
        seat: p.seat,
        nickname: p.nickname,
        online: p.online,
        ready: p.ready,
        left: p.left
      })),
      myPlanes,
      myReady: player.ready,
      enemyReady: opponent ? opponent.ready : false,
      myAttacks,
      enemyAttacks,
      myRemain: Math.max(0, this.rules.PLANE_COUNT - myDestroyed),
      enemyRemain: Math.max(0, this.rules.PLANE_COUNT - enemyDestroyed),
      winnerId: room.winnerId,
      winReason: room.winReason,
      stats: this._buildStats(room),
      rematchVotes: room.rematchVotes.slice(),
      matchNumber: room.matchNumber,
      chatMessages: room.chatHistory.map((m) => ({ ...m }))
    };

    if (room.status === 'FINISHED') {
      snapshot.allPlanes = this._buildAllPlanes(room);
    }

    return snapshot;
  }

  _sendRoomState(room, player) {
    if (!player || !player.ws) {
      return;
    }
    this._send(player.ws, 'room_state', this._buildRoomState(room, player));
  }

  _buildAllPlanes(room) {
    const allPlanes = {};
    for (const p of room.players) {
      allPlanes[p.id] = p.planes ? clonePlanes(p.planes) : [];
    }
    return allPlanes;
  }

  _buildAllAttacks(room) {
    const attacks = {};
    for (const p of room.players) {
      attacks[p.id] = { ...p.attacks };
    }
    return attacks;
  }

  _buildStats(room) {
    const stats = {};
    for (const p of room.players) {
      stats[p.id] = { ...p.stats };
    }
    return stats;
  }

  _createRoomRecord(code) {
    const now = Date.now();
    return {
      code,
      status: 'WAITING',
      players: [],
      phaseEndsAt: null,
      turnEndsAt: null,
      turn: null,
      lastFirstTurn: null,
      winnerId: null,
      winReason: null,
      rematchVotes: [],
      matchNumber: 1,
      chatHistory: [],
      chatSeq: 0,
      phaseTimer: null,
      turnTimer: null,
      idleTimer: null,
      createdAt: now,
      lastActivityAt: now
    };
  }

  _createPlayerRecord(seat, nickname) {
    return {
      id: seat === 0 ? 'p1' : 'p2',
      seat,
      token: crypto.randomBytes(16).toString('hex'),
      nickname,
      ws: null,
      online: false,
      left: false,
      disconnectedAt: null,
      reconnectTimer: null,
      planes: null,
      ready: false,
      autoPlaced: false,
      lastChatAt: 0,
      attacks: {},
      stats: createEmptyStats()
    };
  }

  _generateUniqueRoomCode() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      let code = '';
      for (let i = 0; i < ROOM_CODE_LENGTH; i += 1) {
        code += ROOM_CODE_ALPHABET[crypto.randomInt(ROOM_CODE_ALPHABET.length)];
      }
      if (!this.rooms.has(code)) {
        return code;
      }
    }
    return '';
  }

  _attachSocket(ws, room, player) {
    if (player.ws && player.ws !== ws) {
      const oldWs = player.ws;
      this.socketIndex.delete(oldWs);
      try {
        oldWs.close(4000, 'Replaced by new session');
      } catch (_) {
        // ignore
      }
    }
    this._clearPlayerReconnectTimer(player);
    player.ws = ws;
    player.online = true;
    player.disconnectedAt = null;
    this.socketIndex.set(ws, { roomCode: room.code, playerId: player.id });
  }

  _detachSocketFromAnyRoom(ws, opts = {}) {
    const ctx = this._getSocketContext(ws);
    if (!ctx) {
      return;
    }
    if (opts.skipIfSame && opts.skipIfSame.room === ctx.room && opts.skipIfSame.player === ctx.player) {
      return;
    }
    this._leaveRoomInternal(ctx.room, ctx.player, ws);
  }

  _getSocketContext(ws) {
    const ref = this.socketIndex.get(ws);
    if (!ref) {
      return null;
    }
    const room = this.rooms.get(ref.roomCode);
    if (!room) {
      this.socketIndex.delete(ws);
      return null;
    }
    const player = this._getPlayer(room, ref.playerId);
    if (!player) {
      this.socketIndex.delete(ws);
      return null;
    }
    return { room, player };
  }

  _getPlayer(room, playerId) {
    return room.players.find((p) => p.id === playerId) || null;
  }

  _getOpponent(room, playerId) {
    return room.players.find((p) => p.id !== playerId) || null;
  }

  _touchRoom(room) {
    room.lastActivityAt = Date.now();
    this._clearIdleTimer(room);
    if (this.roomIdleTtlMs > 0) {
      room.idleTimer = setTimeout(() => {
        this._destroyRoom(room.code);
      }, this.roomIdleTtlMs);
      if (room.idleTimer.unref) {
        room.idleTimer.unref();
      }
    }
  }

  _destroyRoom(roomCode) {
    const room = this.rooms.get(roomCode);
    if (!room) {
      return;
    }
    this._clearRoomTimers(room);
    for (const p of room.players) {
      if (p.ws) {
        this.socketIndex.delete(p.ws);
        p.ws = null;
      }
    }
    this.rooms.delete(roomCode);
  }

  _clearPhaseTimer(room) {
    if (room.phaseTimer) {
      clearTimeout(room.phaseTimer);
      room.phaseTimer = null;
    }
  }

  _clearTurnTimer(room) {
    if (room.turnTimer) {
      clearTimeout(room.turnTimer);
      room.turnTimer = null;
    }
  }

  _clearIdleTimer(room) {
    if (room.idleTimer) {
      clearTimeout(room.idleTimer);
      room.idleTimer = null;
    }
  }

  _clearPlayerReconnectTimer(player) {
    if (player.reconnectTimer) {
      clearTimeout(player.reconnectTimer);
      player.reconnectTimer = null;
    }
  }

  _clearRoomTimers(room) {
    this._clearPhaseTimer(room);
    this._clearTurnTimer(room);
    this._clearIdleTimer(room);
    for (const p of room.players) {
      this._clearPlayerReconnectTimer(p);
    }
  }

  _broadcast(room, type, payload) {
    for (const p of room.players) {
      if (p.ws) {
        this._send(p.ws, type, payload);
      }
    }
  }

  _send(ws, type, payload) {
    if (!ws || typeof ws.send !== 'function') {
      return false;
    }
    return ws.send(JSON.stringify({ type, payload }));
  }

  _sendError(ws, code, message) {
    return this._send(ws, 'error', { code, message });
  }
}

module.exports = {
  RoomManager,
  ROOM_CODE_ALPHABET,
  CHAT_STICKERS,
  DEFAULT_PLACE_TIMEOUT_MS,
  DEFAULT_TURN_TIMEOUT_MS,
  DEFAULT_RECONNECT_GRACE_MS,
  DEFAULT_ROOM_IDLE_TTL_MS,
  DEFAULT_CHAT_COOLDOWN_MS,
  MAX_NICKNAME_LENGTH,
  MAX_CHAT_LENGTH,
  MAX_CHAT_HISTORY,
  normalizeRoomCode,
  normalizeNickname,
  isValidRoomCode
};
