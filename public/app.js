(function () {
  'use strict';

  var COL_LABELS = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
  var DIR_ARROW = { UP: '↑', RIGHT: '→', DOWN: '↓', LEFT: '←' };
  var PLACE_TIMEOUT_MS = 60000;
  var TURN_TIMEOUT_MS = 60000;
  var CHAT_MAX_CHARS = 50;
  var NICKNAME_MAX_CHARS = 12;
  var SESSION_KEY = 'plane_online_session_v1';
  var SOUND_KEY = 'plane_online_sound_v1';

  var CHAT_STICKERS = [
    { id: 'hello', label: '你好', src: '/stickers/hello.png' },
    { id: 'nani', label: '纳尼', src: '/stickers/nani.png' },
    { id: 'smug', label: '得意', src: '/stickers/smug.png' },
    { id: 'sad', label: '伤心', src: '/stickers/sad.png' },
    { id: 'shy', label: '害羞', src: '/stickers/shy.png' },
    { id: 'think', label: '思考', src: '/stickers/think.png' },
    { id: 'angry', label: '生气', src: '/stickers/angry.png' }
  ];
  var STICKER_BY_ID = {};
  for (var si = 0; si < CHAT_STICKERS.length; si += 1) {
    STICKER_BY_ID[CHAT_STICKERS[si].id] = CHAT_STICKERS[si];
  }

  // Crisp minimalist inline SVG markers (zero emoji spam)
  var SVG_HEAD = {
    UP: '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 12 10 6 15 12"/><circle cx="10" cy="13.5" r="1.4" fill="currentColor" stroke="none"/></svg>',
    RIGHT: '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="8 5 14 10 8 15"/><circle cx="6.5" cy="10" r="1.4" fill="currentColor" stroke="none"/></svg>',
    DOWN: '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 8 10 14 15 8"/><circle cx="10" cy="6.5" r="1.4" fill="currentColor" stroke="none"/></svg>',
    LEFT: '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="12 5 6 10 12 15"/><circle cx="13.5" cy="10" r="1.4" fill="currentColor" stroke="none"/></svg>'
  };
  var SVG_MISS = '<svg class="cell-svg cell-svg-dot" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="3" fill="currentColor"/></svg>';
  var SVG_HIT = '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><polygon points="10 3.5 16.5 10 10 16.5 3.5 10"/></svg>';
  var SVG_KILL = '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="10" cy="10" r="6.5" stroke-width="1.5"/><line x1="6" y1="6" x2="14" y2="14"/><line x1="14" y1="6" x2="6" y2="14"/></svg>';
  var SVG_CONFLICT = '<svg class="cell-svg" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><line x1="6" y1="6" x2="14" y2="14"/><line x1="14" y1="6" x2="6" y2="14"/></svg>';
  var MARK_O_HTML = '<span class="cell-mark-o" aria-hidden="true">O</span>';

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function getRules() {
    return window.PlaneGame && window.PlaneGame.Rules ? window.PlaneGame.Rules : null;
  }

  function $(id) {
    return document.getElementById(id);
  }

  function showEl(el) {
    if (!el) {
      return;
    }
    el.classList.remove('is-hidden');
    el.hidden = false;
  }

  function hideEl(el) {
    if (!el) {
      return;
    }
    el.classList.add('is-hidden');
    el.hidden = true;
  }

  function clonePlane(p) {
    if (!p) {
      return null;
    }
    return { row: p.row, col: p.col, dir: p.dir };
  }

  function clonePlanesArray(list) {
    if (!Array.isArray(list)) {
      return [];
    }
    var out = [];
    for (var i = 0; i < list.length; i += 1) {
      if (list[i]) {
        out.push(clonePlane(list[i]));
      }
    }
    return out;
  }

  function cloneAttackMap(map) {
    var out = {};
    if (!map || typeof map !== 'object') {
      return out;
    }
    var keys = Object.keys(map);
    for (var i = 0; i < keys.length; i += 1) {
      out[keys[i]] = map[keys[i]];
    }
    return out;
  }

  function cellKey(row, col) {
    return row + ',' + col;
  }

  function formatCoord(row, col) {
    return COL_LABELS[col] + String(row + 1);
  }

  function normalizeRoomCode(raw) {
    return String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  }

  function formatTimer(ms) {
    var sec = Math.max(0, Math.ceil(ms / 1000));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }

  function computeAttackStats(attackMap) {
    var keys = Object.keys(attackMap || {});
    var shots = keys.length;
    var hits = 0;
    for (var i = 0; i < keys.length; i += 1) {
      var res = attackMap[keys[i]];
      if (res === 'HIT' || res === 'KILL') {
        hits += 1;
      }
    }
    var acc = shots > 0 ? Math.round((hits / shots) * 100) + '%' : '0%';
    return { shots: shots, hits: hits, accuracy: acc };
  }

  /* ==================== 柔和 Web Audio 音效 ==================== */

  var soundEnabled = true;
  var audioCtx = null;

  function loadSoundPref() {
    try {
      var saved = window.localStorage.getItem(SOUND_KEY);
      if (saved === '0') {
        soundEnabled = false;
      }
    } catch (e) {
      // Ignore storage restrictions
    }
  }

  function saveSoundPref() {
    try {
      window.localStorage.setItem(SOUND_KEY, soundEnabled ? '1' : '0');
    } catch (e) {
      // Ignore storage restrictions
    }
  }

  function getAudioContext() {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) {
      return null;
    }
    if (!audioCtx) {
      audioCtx = new Ctx();
    }
    if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
      audioCtx.resume().catch(function () {});
    }
    return audioCtx;
  }

  function playNote(ctx, freq, startOffset, duration, peakGain, type) {
    var now = ctx.currentTime + startOffset;
    var osc = ctx.createOscillator();
    var gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.014);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playSound(kind) {
    if (!soundEnabled) {
      return;
    }
    try {
      var ctx = getAudioContext();
      if (!ctx) {
        return;
      }
      if (kind === 'tap') {
        playNote(ctx, 520, 0, 0.07, 0.045, 'sine');
      } else if (kind === 'miss') {
        playNote(ctx, 290, 0, 0.11, 0.04, 'triangle');
      } else if (kind === 'hit') {
        playNote(ctx, 440, 0, 0.12, 0.055, 'sine');
        playNote(ctx, 587, 0.06, 0.14, 0.05, 'sine');
      } else if (kind === 'kill') {
        playNote(ctx, 523, 0, 0.14, 0.06, 'sine');
        playNote(ctx, 659, 0.07, 0.15, 0.06, 'sine');
        playNote(ctx, 784, 0.14, 0.22, 0.065, 'sine');
      } else if (kind === 'timeout') {
        playNote(ctx, 370, 0, 0.12, 0.05, 'triangle');
        playNote(ctx, 311, 0.14, 0.16, 0.05, 'triangle');
      } else if (kind === 'win') {
        playNote(ctx, 523, 0, 0.18, 0.06, 'sine');
        playNote(ctx, 659, 0.1, 0.18, 0.06, 'sine');
        playNote(ctx, 784, 0.2, 0.2, 0.06, 'sine');
        playNote(ctx, 1046, 0.32, 0.38, 0.07, 'sine');
      } else if (kind === 'lose') {
        playNote(ctx, 440, 0, 0.18, 0.05, 'sine');
        playNote(ctx, 392, 0.15, 0.2, 0.05, 'sine');
        playNote(ctx, 349, 0.32, 0.32, 0.05, 'sine');
      }
    } catch (e) {
      // Ignore Web Audio errors
    }
  }

  /* ==================== 终局克制庆祝画布动画 ==================== */

  var celebAnimId = null;

  function stopCelebration() {
    if (celebAnimId) {
      cancelAnimationFrame(celebAnimId);
      celebAnimId = null;
    }
    var canvas = dom.celebrationCanvas;
    if (canvas) {
      var ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.clearRect(0, 0, canvas.width, canvas.height);
      }
    }
  }

  function startCelebration(won) {
    stopCelebration();
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return;
    }
    var canvas = dom.celebrationCanvas;
    if (!canvas || !canvas.getContext) {
      return;
    }
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      return;
    }

    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = window.innerWidth;
    var h = window.innerHeight;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    var palette = won
      ? ['#4E6E8E', '#7D9DBB', '#D49A6A', '#C46860', '#B5C2CE', '#E2D6C5']
      : ['#8A96A3', '#B5BEC8', '#CFCAC0'];

    // Minimalist gliding paper planes
    var planes = [];
    var planeCount = won ? 5 : 2;
    for (var i = 0; i < planeCount; i += 1) {
      var fromLeft = i % 2 === 0;
      planes.push({
        x: fromLeft ? -40 - i * 45 : w + 40 + i * 45,
        y: h * (0.18 + i * 0.14),
        vx: (fromLeft ? 1 : -1) * (won ? 210 + i * 26 : 120 + i * 18),
        vy: -32 - i * 8,
        waveAmp: 14 + (i % 3) * 6,
        waveFreq: 2.2 + i * 0.35,
        phase: i * 1.1,
        scale: won ? (0.85 + (i % 3) * 0.16) : 0.8,
        color: palette[i % palette.length],
        trail: []
      });
    }

    // Soft floating paper confetti slips
    var particles = [];
    var count = won ? 46 : 16;
    for (var p = 0; p < count; p += 1) {
      particles.push({
        x: w * (0.12 + Math.random() * 0.76),
        y: -15 - Math.random() * h * 0.32,
        vx: (Math.random() - 0.5) * (won ? 75 : 30),
        vy: won ? (65 + Math.random() * 110) : (35 + Math.random() * 45),
        size: won ? (5 + Math.random() * 5) : (3 + Math.random() * 3),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 2.4,
        color: palette[p % palette.length],
        shape: p % 3
      });
    }

    var durationMs = won ? 3600 : 2300;
    var fadeStart = durationMs - 850;
    var startTime = performance.now();
    var lastTime = startTime;

    function drawMiniPaperPlane(c, x, y, angle, scale, color, alpha) {
      c.save();
      c.globalAlpha = alpha;
      c.translate(x, y);
      c.rotate(angle);
      c.scale(scale, scale);
      c.beginPath();
      c.moveTo(16, 0);
      c.lineTo(-12, -8);
      c.lineTo(-6, 0);
      c.lineTo(-12, 8);
      c.closePath();
      c.fillStyle = color;
      c.fill();
      c.beginPath();
      c.moveTo(16, 0);
      c.lineTo(-6, 0);
      c.strokeStyle = 'rgba(255, 255, 255, 0.55)';
      c.lineWidth = 1.2;
      c.stroke();
      c.restore();
    }

    function frame(now) {
      var elapsed = now - startTime;
      var dt = Math.min(0.05, (now - lastTime) / 1000);
      lastTime = now;

      if (elapsed >= durationMs) {
        stopCelebration();
        return;
      }

      var globalAlpha = elapsed > fadeStart
        ? Math.max(0, 1 - (elapsed - fadeStart) / (durationMs - fadeStart))
        : Math.min(1, elapsed / 240);

      ctx.clearRect(0, 0, w, h);

      // Draw drifting paper slips
      for (var k = 0; k < particles.length; k += 1) {
        var pt = particles[k];
        pt.x += pt.vx * dt + Math.sin(elapsed * 0.002 + k) * 14 * dt;
        pt.y += pt.vy * dt;
        pt.vy += (won ? 18 : 6) * dt;
        pt.rot += pt.vrot * dt;

        ctx.save();
        ctx.globalAlpha = globalAlpha * (won ? 0.72 : 0.42);
        ctx.translate(pt.x, pt.y);
        ctx.rotate(pt.rot);
        ctx.fillStyle = pt.color;
        if (pt.shape === 0) {
          ctx.fillRect(-pt.size * 0.65, -pt.size * 0.35, pt.size * 1.3, pt.size * 0.7);
        } else if (pt.shape === 1) {
          ctx.beginPath();
          ctx.moveTo(0, -pt.size * 0.6);
          ctx.lineTo(pt.size * 0.55, 0);
          ctx.lineTo(0, pt.size * 0.6);
          ctx.lineTo(-pt.size * 0.55, 0);
          ctx.closePath();
          ctx.fill();
        } else {
          ctx.beginPath();
          ctx.arc(0, 0, pt.size * 0.35, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.restore();
      }

      // Draw minimalist gliding paper planes + dotted trails
      for (var j = 0; j < planes.length; j += 1) {
        var pl = planes[j];
        var waveVy = Math.cos((elapsed / 1000) * pl.waveFreq + pl.phase) * pl.waveAmp;
        pl.x += pl.vx * dt;
        pl.y += (pl.vy + waveVy) * dt;
        var angle = Math.atan2(pl.vy + waveVy, pl.vx);

        pl.trail.push({ x: pl.x, y: pl.y });
        if (pl.trail.length > 26) {
          pl.trail.shift();
        }

        if (pl.trail.length > 2) {
          ctx.save();
          ctx.globalAlpha = globalAlpha * 0.28;
          ctx.strokeStyle = pl.color;
          ctx.lineWidth = 1.2;
          ctx.setLineDash([3, 5]);
          ctx.beginPath();
          ctx.moveTo(pl.trail[0].x, pl.trail[0].y);
          for (var t = 1; t < pl.trail.length; t += 1) {
            ctx.lineTo(pl.trail[t].x, pl.trail[t].y);
          }
          ctx.stroke();
          ctx.restore();
        }

        drawMiniPaperPlane(ctx, pl.x, pl.y, angle, pl.scale, pl.color, globalAlpha * 0.88);
      }

      celebAnimId = requestAnimationFrame(frame);
    }

    celebAnimId = requestAnimationFrame(frame);
  }

  /* ==================== 应用状态 ==================== */

  var state = {
    view: 'home', // 'home' | 'waiting' | 'placing' | 'playing' | 'finished'
    mode: 'online', // 'online' | 'ai'

    // Online session & socket
    ws: null,
    wsConnectingPromise: null,
    manualClose: false,
    reconnectTimer: null,
    reconnectAttempts: 0,
    heartbeatTimer: null,
    autoReconnectingOnBoot: false,
    clockOffsetMs: 0,

    roomCode: '',
    playerId: '',
    playerToken: '',
    seat: 0,
    nickname: '',
    status: 'IDLE', // 'IDLE' | 'WAITING' | 'PLACING' | 'PLAYING' | 'FINISHED'
    matchNumber: 0,
    players: [],

    // Placement
    placedPlanes: [null, null, null],
    slotDirs: ['UP', 'UP', 'UP'],
    selectedSlot: 0,
    drag: null,
    myReady: false,
    enemyReady: false,
    phaseEndsAt: 0,
    phaseDurationMs: PLACE_TIMEOUT_MS,

    // Battle
    myPlanes: [],
    enemyPlanesAi: [],
    myAttacks: {},
    enemyAttacks: {},
    localFlags: {},
    myRemain: 3,
    enemyRemain: 3,
    turn: '',
    turnEndsAt: 0,
    turnDurationMs: TURN_TIMEOUT_MS,
    toolMode: 'attack', // 'attack' | 'flag'
    mobileBoardTab: 'enemy', // 'enemy' | 'mine'
    hasUnreadMineHit: false,
    lastEnemyKey: '',
    lastMyKey: '',
    aiThinkTimer: null,
    aiSessionId: 0,

    // Finished
    winnerId: '',
    winReason: '',
    allPlanes: null,
    stats: null,
    rematchVotes: [],
    hasPlayedCelebration: false,

    // Online Chat
    chatMessages: [],
    chatOpen: false,
    chatStickersOpen: false,
    chatUnread: 0,
    chatPreviewTimer: null
  };

  var dom = {};
  var placeCells = [];
  var enemyCells = [];
  var myCells = [];
  var replayEnemyCells = [];
  var replayMyCells = [];
  var toastTimer = null;
  var tickInterval = null;

  function cacheDom() {
    dom.celebrationCanvas = $('celebration-canvas');
    dom.btnBrandHome = $('btn-brand-home');
    dom.connIndicator = $('conn-indicator');
    dom.connText = $('conn-text');
    dom.btnRules = $('btn-rules');
    dom.btnSound = $('btn-sound');
    dom.iconSoundOn = $('icon-sound-on');
    dom.iconSoundOff = $('icon-sound-off');
    dom.soundLabel = $('sound-label');

    dom.viewHome = $('view-home');
    dom.viewWaiting = $('view-waiting');
    dom.viewPlacing = $('view-placing');
    dom.viewPlaying = $('view-playing');
    dom.viewFinished = $('view-finished');

    dom.inputRoomCode = $('input-room-code');
    dom.inputNickname = $('input-nickname');
    dom.homeError = $('home-error');
    dom.btnJoinOrCreate = $('btn-join-or-create');
    dom.btnAiMode = $('btn-ai-mode');

    dom.waitingRoomCode = $('waiting-room-code');
    dom.btnCopyLink = $('btn-copy-link');
    dom.btnCopyCode = $('btn-copy-code');
    dom.waitingLinkBox = $('waiting-link-box');
    dom.waitingInviteUrl = $('waiting-invite-url');
    dom.btnLeaveWaiting = $('btn-leave-waiting');

    dom.placingModeTag = $('placing-mode-tag');
    dom.placingPeerStatus = $('placing-peer-status');
    dom.placingTimer = $('placing-timer');
    dom.placeBoard = $('place-board');
    dom.placeProgress = $('place-progress');
    dom.placeSlots = $('place-slots');
    dom.slotStatus0 = $('slot-status-0');
    dom.slotStatus1 = $('slot-status-1');
    dom.slotStatus2 = $('slot-status-2');
    dom.placeHint = $('place-hint');
    dom.btnRotate = $('btn-rotate');
    dom.btnRandom = $('btn-random');
    dom.btnClear = $('btn-clear');
    dom.btnSubmitPlanes = $('btn-submit-planes');
    dom.placingWaitNote = $('placing-wait-note');
    dom.btnPlacingLeave = $('btn-placing-leave');

    dom.turnDot = $('turn-dot');
    dom.turnIndicator = $('turn-indicator');
    dom.battleRoomTag = $('battle-room-tag');
    dom.peerOnlineBadge = $('peer-online-badge');
    dom.turnTimer = $('turn-timer');
    dom.turnProgressBar = $('turn-progress-bar');
    dom.battleRemainEnemy = $('battle-remain-enemy');
    dom.battleRemainMy = $('battle-remain-my');
    dom.battleLog = $('battle-log');
    dom.btnMobileEnemy = $('btn-mobile-enemy');
    dom.btnMobileMine = $('btn-mobile-mine');
    dom.mineHitDot = $('mine-hit-dot');
    dom.panelEnemyBoard = $('panel-enemy-board');
    dom.panelMyBoard = $('panel-my-board');
    dom.btnModeAttack = $('btn-mode-attack');
    dom.btnModeFlag = $('btn-mode-flag');
    dom.enemyBoard = $('enemy-board');
    dom.myBoard = $('my-board');
    dom.myBoardSub = $('my-board-sub');
    dom.btnBattleLeave = $('btn-battle-leave');

    dom.resultHeaderCard = $('result-header-card');
    dom.resultTitle = $('result-title');
    dom.resultReason = $('result-reason');
    dom.statMyShots = $('stat-my-shots');
    dom.statMyAcc = $('stat-my-acc');
    dom.statEnemyShots = $('stat-enemy-shots');
    dom.statEnemyAcc = $('stat-enemy-acc');
    dom.rematchHint = $('rematch-hint');
    dom.btnRematch = $('btn-rematch');
    dom.btnResultHome = $('btn-result-home');
    dom.replayEnemyBoard = $('replay-enemy-board');
    dom.replayMyBoard = $('replay-my-board');

    dom.modalRules = $('modal-rules');
    dom.btnRulesClose = $('btn-rules-close');
    dom.modalConfirm = $('modal-confirm');
    dom.modalConfirmDesc = $('modal-confirm-desc');
    dom.btnConfirmCancel = $('btn-confirm-cancel');
    dom.btnConfirmOk = $('btn-confirm-ok');

    dom.chatWidget = $('chat-widget');
    dom.chatPanel = $('chat-panel');
    dom.btnChatClose = $('btn-chat-close');
    dom.chatList = $('chat-list');
    dom.chatStickerTray = $('chat-sticker-tray');
    dom.btnChatStickers = $('btn-chat-stickers');
    dom.chatInput = $('chat-input');
    dom.btnChatSend = $('btn-chat-send');
    dom.chatCounter = $('chat-counter');
    dom.chatPreview = $('chat-preview');
    dom.btnChatToggle = $('btn-chat-toggle');
    dom.chatUnread = $('chat-unread');

    dom.toast = $('toast');
  }

  /* ==================== 工具与会话存储 ==================== */

  function showToast(message, duration) {
    if (!dom.toast || !message) {
      return;
    }
    dom.toast.textContent = message;
    showEl(dom.toast);
    if (toastTimer) {
      clearTimeout(toastTimer);
    }
    toastTimer = setTimeout(function () {
      hideEl(dom.toast);
      toastTimer = null;
    }, duration || 2400);
  }

  function showHomeError(msg) {
    if (!msg) {
      hideEl(dom.homeError);
      dom.homeError.textContent = '';
      return;
    }
    dom.homeError.textContent = msg;
    showEl(dom.homeError);
  }

  function saveSession() {
    if (state.mode !== 'online' || !state.roomCode || !state.playerToken) {
      return;
    }
    try {
      window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({
        roomCode: state.roomCode,
        playerToken: state.playerToken,
        nickname: state.nickname
      }));
    } catch (e) {
      // Ignore sessionStorage errors
    }
  }

  function loadSession() {
    try {
      var raw = window.sessionStorage.getItem(SESSION_KEY);
      if (!raw) {
        return null;
      }
      var parsed = JSON.parse(raw);
      if (parsed && parsed.roomCode && parsed.playerToken) {
        return parsed;
      }
    } catch (e) {
      // Ignore parse/storage errors
    }
    return null;
  }

  function clearSession() {
    try {
      window.sessionStorage.removeItem(SESSION_KEY);
    } catch (e) {
      // Ignore
    }
  }

  function updateUrlRoomParam(code) {
    if (!window.history || typeof window.history.replaceState !== 'function') {
      return;
    }
    try {
      var url = new URL(window.location.href);
      if (code) {
        url.searchParams.set('room', code);
      } else {
        url.searchParams.delete('room');
      }
      window.history.replaceState({}, '', url.pathname + url.search);
    } catch (e) {
      // Ignore URL update errors
    }
  }

  function syncServerClock(serverNow) {
    if (typeof serverNow === 'number' && isFinite(serverNow) && serverNow > 0) {
      state.clockOffsetMs = serverNow - Date.now();
    }
  }

  function getAlignedNow() {
    return Date.now() + (state.mode === 'online' ? state.clockOffsetMs : 0);
  }

  function updateSoundUi() {
    dom.btnSound.setAttribute('aria-pressed', soundEnabled ? 'true' : 'false');
    if (soundEnabled) {
      showEl(dom.iconSoundOn);
      hideEl(dom.iconSoundOff);
    } else {
      hideEl(dom.iconSoundOn);
      showEl(dom.iconSoundOff);
    }
  }

  function setConnIndicator(mode) {
    if (!mode || mode === 'hidden') {
      hideEl(dom.connIndicator);
      return;
    }
    showEl(dom.connIndicator);
    dom.connIndicator.classList.remove('is-reconnecting', 'is-offline');
    if (mode === 'connected') {
      dom.connText.textContent = '已连接';
    } else if (mode === 'reconnecting') {
      dom.connIndicator.classList.add('is-reconnecting');
      dom.connText.textContent = '重连中…';
    } else {
      dom.connIndicator.classList.add('is-offline');
      dom.connText.textContent = '已断开';
    }
  }

  function switchView(nextView) {
    if (nextView !== 'finished') {
      stopCelebration();
      state.hasPlayedCelebration = false;
    }
    if (state.view === 'playing' && nextView !== 'playing') {
      hideEl(dom.modalConfirm);
    }

    state.view = nextView;
    var views = {
      home: dom.viewHome,
      waiting: dom.viewWaiting,
      placing: dom.viewPlacing,
      playing: dom.viewPlaying,
      finished: dom.viewFinished
    };
    var keys = Object.keys(views);
    for (var i = 0; i < keys.length; i += 1) {
      var k = keys[i];
      if (k === nextView) {
        showEl(views[k]);
      } else {
        hideEl(views[k]);
      }
    }
    if (typeof window.scrollTo === 'function') {
      window.scrollTo(0, 0);
    }
    updateChatVisibility();
  }

  /* ==================== 联机聊天（仅双人在线房间，限 50 字） ==================== */

  function normalizeChatText(raw) {
    return String(raw || '').replace(/\r?\n/g, ' ').trim();
  }

  function countCodePoints(text) {
    return Array.from(String(text || '')).length;
  }

  function formatChatTime(ts) {
    var d = new Date(typeof ts === 'number' && isFinite(ts) ? ts : Date.now());
    var hh = String(d.getHours()).padStart(2, '0');
    var mm = String(d.getMinutes()).padStart(2, '0');
    return hh + ':' + mm;
  }

  function hideChatPreview() {
    if (state.chatPreviewTimer) {
      clearTimeout(state.chatPreviewTimer);
      state.chatPreviewTimer = null;
    }
    hideEl(dom.chatPreview);
  }

  function getStickerSpec(stickerId) {
    if (typeof stickerId !== 'string' || !hasOwn(STICKER_BY_ID, stickerId)) {
      return null;
    }
    return STICKER_BY_ID[stickerId];
  }

  function closeStickerTray() {
    state.chatStickersOpen = false;
    hideEl(dom.chatStickerTray);
    if (dom.btnChatStickers) {
      dom.btnChatStickers.classList.remove('is-active');
      dom.btnChatStickers.setAttribute('aria-expanded', 'false');
    }
  }

  function toggleStickerTray() {
    if (state.mode !== 'online' || !state.roomCode) {
      return;
    }
    state.chatStickersOpen = !state.chatStickersOpen;
    if (state.chatStickersOpen) {
      showEl(dom.chatStickerTray);
    } else {
      hideEl(dom.chatStickerTray);
    }
    if (dom.btnChatStickers) {
      dom.btnChatStickers.classList.toggle('is-active', state.chatStickersOpen);
      dom.btnChatStickers.setAttribute('aria-expanded', state.chatStickersOpen ? 'true' : 'false');
    }
  }

  function buildStickerTray() {
    if (!dom.chatStickerTray) {
      return;
    }
    dom.chatStickerTray.textContent = '';
    var frag = document.createDocumentFragment();
    for (var i = 0; i < CHAT_STICKERS.length; i += 1) {
      var st = CHAT_STICKERS[i];
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sticker-option';
      btn.setAttribute('data-sticker-id', st.id);
      btn.setAttribute('aria-label', '发送表情 ' + st.label);

      var img = document.createElement('img');
      img.className = 'sticker-thumb';
      img.src = st.src;
      img.alt = st.label;
      img.loading = 'lazy';

      var lbl = document.createElement('span');
      lbl.textContent = st.label;

      btn.appendChild(img);
      btn.appendChild(lbl);
      frag.appendChild(btn);
    }
    dom.chatStickerTray.appendChild(frag);
  }

  function sendStickerMessage(stickerId) {
    if (state.mode !== 'online' || !state.roomCode) {
      return;
    }
    var spec = getStickerSpec(stickerId);
    if (!spec) {
      return;
    }
    closeStickerTray();
    playSound('tap');
    sendWs('chat_send', { stickerId: spec.id }).catch(function () {
      showToast('表情发送失败，请检查网络连接');
    });
  }

  function showChatPreview(msg) {
    if (!dom.chatPreview || state.chatOpen || state.mode !== 'online') {
      return;
    }
    var sender = (msg && msg.senderNickname) ? String(msg.senderNickname) : '对方';
    var stickerSpec = msg && msg.kind === 'sticker' ? getStickerSpec(msg.stickerId) : null;

    dom.chatPreview.textContent = '';
    if (stickerSpec) {
      var thumb = document.createElement('img');
      thumb.className = 'chat-preview-thumb';
      thumb.src = stickerSpec.src;
      thumb.alt = stickerSpec.label;
      dom.chatPreview.appendChild(thumb);
    }

    var textSpan = document.createElement('span');
    textSpan.className = 'chat-preview-text';
    if (stickerSpec) {
      textSpan.textContent = sender + '：[' + stickerSpec.label + ']';
    } else {
      var body = (msg && msg.text) ? String(msg.text) : '';
      textSpan.textContent = sender + '：' + body;
    }
    dom.chatPreview.appendChild(textSpan);

    showEl(dom.chatPreview);
    if (state.chatPreviewTimer) {
      clearTimeout(state.chatPreviewTimer);
    }
    state.chatPreviewTimer = setTimeout(function () {
      hideEl(dom.chatPreview);
      state.chatPreviewTimer = null;
    }, 3500);
  }

  function updateChatUnreadBadge() {
    if (!dom.chatUnread) {
      return;
    }
    if (state.chatUnread > 0 && !state.chatOpen) {
      dom.chatUnread.textContent = state.chatUnread > 99 ? '99+' : String(state.chatUnread);
      showEl(dom.chatUnread);
    } else {
      dom.chatUnread.textContent = '0';
      hideEl(dom.chatUnread);
    }
  }

  function updateChatVisibility() {
    var visible = state.mode === 'online' && !!state.roomCode && state.view !== 'home';
    if (visible) {
      showEl(dom.chatWidget);
      updateChatUnreadBadge();
      updateChatComposer();
    } else {
      hideChatPreview();
      closeStickerTray();
      state.chatOpen = false;
      hideEl(dom.chatPanel);
      hideEl(dom.chatWidget);
      if (dom.btnChatToggle) {
        dom.btnChatToggle.setAttribute('aria-expanded', 'false');
      }
    }
  }

  function renderChatList() {
    if (!dom.chatList) {
      return;
    }
    dom.chatList.textContent = '';

    if (!state.chatMessages.length) {
      var empty = document.createElement('p');
      empty.className = 'chat-empty';
      empty.textContent = '发句简短的话或表情打个招呼吧（限50字）';
      dom.chatList.appendChild(empty);
      return;
    }

    var frag = document.createDocumentFragment();
    for (var i = 0; i < state.chatMessages.length; i += 1) {
      var msg = state.chatMessages[i];
      var isMine = msg.senderId === state.playerId;

      var item = document.createElement('div');
      item.className = isMine ? 'chat-item is-mine' : 'chat-item';

      var meta = document.createElement('span');
      meta.className = 'chat-meta';
      var senderLabel = isMine ? '我' : (msg.senderNickname || '对方');
      meta.textContent = senderLabel + ' · ' + formatChatTime(msg.sentAt);
      item.appendChild(meta);

      var stickerSpec = msg.kind === 'sticker' ? getStickerSpec(msg.stickerId) : null;
      if (stickerSpec) {
        var card = document.createElement('div');
        card.className = 'chat-sticker-card';

        var img = document.createElement('img');
        img.className = 'chat-sticker-img';
        img.src = stickerSpec.src;
        img.alt = stickerSpec.label;
        img.loading = 'lazy';

        card.appendChild(img);
        item.appendChild(card);
      } else {
        var bubble = document.createElement('div');
        bubble.className = 'chat-bubble';
        bubble.textContent = msg.text;
        item.appendChild(bubble);
      }

      frag.appendChild(item);
    }

    dom.chatList.appendChild(frag);
    dom.chatList.scrollTop = dom.chatList.scrollHeight;
  }

  function normalizeIncomingChatItem(m, fallbackId) {
    if (!m || typeof m !== 'object') {
      return null;
    }
    var stickerSpec = m.kind === 'sticker' ? getStickerSpec(m.stickerId) : null;
    if (stickerSpec) {
      return {
        id: m.id ? String(m.id) : fallbackId,
        kind: 'sticker',
        senderId: m.senderId || '',
        senderNickname: m.senderNickname || '',
        stickerId: stickerSpec.id,
        stickerLabel: stickerSpec.label,
        text: typeof m.text === 'string' && m.text ? m.text : ('[' + stickerSpec.label + ']'),
        sentAt: m.sentAt || Date.now()
      };
    }
    if (typeof m.text !== 'string') {
      return null;
    }
    return {
      id: m.id ? String(m.id) : fallbackId,
      kind: 'text',
      senderId: m.senderId || '',
      senderNickname: m.senderNickname || '',
      stickerId: '',
      stickerLabel: '',
      text: m.text,
      sentAt: m.sentAt || Date.now()
    };
  }

  function syncChatHistory(messages) {
    if (!Array.isArray(messages)) {
      return;
    }
    var seen = {};
    var merged = [];
    var existing = state.chatMessages;
    var i;
    for (i = 0; i < existing.length; i += 1) {
      if (existing[i] && existing[i].id) {
        seen[existing[i].id] = true;
        merged.push(existing[i]);
      }
    }
    for (i = 0; i < messages.length; i += 1) {
      var m = messages[i];
      var entry = normalizeIncomingChatItem(m, 'hist_' + i + '_' + ((m && m.sentAt) || 0));
      if (!entry || seen[entry.id]) {
        continue;
      }
      seen[entry.id] = true;
      merged.push(entry);
    }
    if (merged.length > 50) {
      merged = merged.slice(merged.length - 50);
    }
    state.chatMessages = merged;
    renderChatList();
  }

  function appendChatMessage(msg) {
    var entry = normalizeIncomingChatItem(msg, 'msg_' + Date.now() + '_' + state.chatMessages.length);
    if (!entry) {
      return;
    }
    for (var i = 0; i < state.chatMessages.length; i += 1) {
      if (state.chatMessages[i].id === entry.id) {
        return;
      }
    }
    state.chatMessages.push(entry);
    if (state.chatMessages.length > 50) {
      state.chatMessages.shift();
    }
    renderChatList();

    var isMine = entry.senderId === state.playerId;
    if (!isMine) {
      playSound('tap');
      if (!state.chatOpen) {
        state.chatUnread += 1;
        updateChatUnreadBadge();
        showChatPreview(entry);
      }
    }
  }

  function updateChatComposer() {
    if (!dom.chatInput || !dom.chatCounter || !dom.btnChatSend) {
      return;
    }
    var raw = dom.chatInput.value || '';
    var rawLen = countCodePoints(raw);
    var trimmed = normalizeChatText(raw);
    var trimmedLen = countCodePoints(trimmed);
    var overOrAtLimit = rawLen >= CHAT_MAX_CHARS;

    dom.chatCounter.textContent = rawLen + '/' + CHAT_MAX_CHARS;
    dom.chatCounter.classList.toggle('is-limit', overOrAtLimit);
    dom.btnChatSend.disabled = state.mode !== 'online' || !state.roomCode || trimmedLen === 0 || trimmedLen > CHAT_MAX_CHARS;
  }

  function openChatPanel() {
    if (state.mode !== 'online' || !state.roomCode) {
      return;
    }
    state.chatOpen = true;
    state.chatUnread = 0;
    hideChatPreview();
    showEl(dom.chatPanel);
    dom.btnChatToggle.setAttribute('aria-expanded', 'true');
    updateChatUnreadBadge();
    renderChatList();
    updateChatComposer();
    setTimeout(function () {
      try {
        dom.chatInput.focus();
      } catch (e) {
        // Ignore focus errors
      }
    }, 30);
  }

  function closeChatPanel() {
    closeStickerTray();
    state.chatOpen = false;
    hideEl(dom.chatPanel);
    dom.btnChatToggle.setAttribute('aria-expanded', 'false');
    updateChatUnreadBadge();
  }

  function toggleChatPanel() {
    if (state.chatOpen) {
      closeChatPanel();
    } else {
      openChatPanel();
    }
  }

  function submitChatMessage() {
    if (state.mode !== 'online' || !state.roomCode) {
      return;
    }
    var text = normalizeChatText(dom.chatInput.value);
    var len = countCodePoints(text);
    if (len === 0) {
      return;
    }
    if (len > CHAT_MAX_CHARS) {
      showToast('单条消息不能超过50字');
      return;
    }
    dom.chatInput.value = '';
    updateChatComposer();
    sendWs('chat_send', { text: text }).catch(function () {
      showToast('消息发送失败，请检查网络连接');
    });
  }

  function resetChatState() {
    hideChatPreview();
    closeStickerTray();
    state.chatMessages = [];
    state.chatOpen = false;
    state.chatUnread = 0;
    if (dom.chatInput) {
      dom.chatInput.value = '';
    }
    renderChatList();
    updateChatComposer();
    updateChatVisibility();
  }

  /* ==================== 棋盘 DOM 构建 ==================== */

  function buildBoardGrid(container, labelPrefix) {
    var cells = new Array(100);
    var frag = document.createDocumentFragment();

    var corner = document.createElement('div');
    corner.className = 'axis-lbl';
    corner.setAttribute('aria-hidden', 'true');
    frag.appendChild(corner);

    for (var cHeader = 0; cHeader < 10; cHeader += 1) {
      var colEl = document.createElement('div');
      colEl.className = 'axis-lbl';
      colEl.textContent = COL_LABELS[cHeader];
      colEl.setAttribute('aria-hidden', 'true');
      frag.appendChild(colEl);
    }

    for (var r = 0; r < 10; r += 1) {
      var rowEl = document.createElement('div');
      rowEl.className = 'axis-lbl';
      rowEl.textContent = String(r + 1);
      rowEl.setAttribute('aria-hidden', 'true');
      frag.appendChild(rowEl);

      for (var c = 0; c < 10; c += 1) {
        var btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'cell-btn';
        btn.setAttribute('data-row', String(r));
        btn.setAttribute('data-col', String(c));
        btn.setAttribute('aria-label', labelPrefix + ' ' + formatCoord(r, c));
        cells[r * 10 + c] = btn;
        frag.appendChild(btn);
      }
    }

    container.textContent = '';
    container.appendChild(frag);
    return cells;
  }

  function renderRevealedGrid(cells, planes, attackMap, latestKey) {
    var Rules = getRules();
    if (!Rules) {
      return;
    }

    var planeCellMap = {};
    if (Array.isArray(planes)) {
      for (var i = 0; i < planes.length; i += 1) {
        var pl = planes[i];
        if (!pl) {
          continue;
        }
        var pCells = Rules.getPlaneCells(pl);
        for (var j = 0; j < pCells.length; j += 1) {
          planeCellMap[cellKey(pCells[j].row, pCells[j].col)] = {
            isHead: pCells[j].isHead,
            dir: pl.dir
          };
        }
      }
    }

    var map = attackMap || {};
    for (var r = 0; r < 10; r += 1) {
      for (var c = 0; c < 10; c += 1) {
        var el = cells[r * 10 + c];
        var key = cellKey(r, c);
        var info = planeCellMap[key];
        var atk = hasOwn(map, key) ? map[key] : '';

        var cls = 'cell-btn';
        var svg = '';

        if (info) {
          cls += info.isHead ? ' is-plane-head' : ' is-plane-body';
          if (info.isHead) {
            svg = SVG_HEAD[info.dir] || SVG_HEAD.UP;
          }
        }

        if (atk === 'MISS') {
          cls += ' cell-miss';
          svg = SVG_MISS;
        } else if (atk === 'HIT') {
          cls += ' cell-hit';
          svg = SVG_HIT;
        } else if (atk === 'KILL') {
          cls += ' cell-kill';
          svg = SVG_KILL;
        }

        if (latestKey && latestKey === key) {
          cls += ' is-latest';
        }

        el.className = cls;
        el.innerHTML = svg;
      }
    }
  }

  /* ==================== WebSocket 连接管理 ==================== */

  function buildWsUrl() {
    var proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return proto + '//' + window.location.host + '/ws';
  }

  function clearSocketTimers() {
    if (state.heartbeatTimer) {
      clearInterval(state.heartbeatTimer);
      state.heartbeatTimer = null;
    }
    if (state.reconnectTimer) {
      clearTimeout(state.reconnectTimer);
      state.reconnectTimer = null;
    }
  }

  function closeSocket(manual) {
    state.manualClose = !!manual;
    clearSocketTimers();
    state.wsConnectingPromise = null;
    if (state.ws) {
      try {
        state.ws.onopen = null;
        state.ws.onmessage = null;
        state.ws.onerror = null;
        state.ws.onclose = null;
        state.ws.close();
      } catch (e) {
        // Ignore close errors
      }
      state.ws = null;
    }
    if (manual) {
      setConnIndicator('hidden');
    }
  }

  function ensureSocketConnected() {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      return Promise.resolve(state.ws);
    }
    if (state.wsConnectingPromise) {
      return state.wsConnectingPromise;
    }

    state.manualClose = false;
    state.wsConnectingPromise = new Promise(function (resolve, reject) {
      var ws;
      try {
        ws = new WebSocket(buildWsUrl());
      } catch (err) {
        state.wsConnectingPromise = null;
        reject(err);
        return;
      }
      state.ws = ws;
      var settled = false;

      ws.onopen = function () {
        settled = true;
        state.wsConnectingPromise = null;
        state.reconnectAttempts = 0;
        if (state.mode === 'online' && state.roomCode) {
          setConnIndicator('connected');
        }
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = setInterval(function () {
          if (state.ws && state.ws.readyState === WebSocket.OPEN) {
            state.ws.send(JSON.stringify({ type: 'ping', payload: {} }));
          }
        }, 25000);
        resolve(ws);
      };

      ws.onmessage = function (event) {
        var msg = null;
        try {
          msg = JSON.parse(event.data);
        } catch (e) {
          return;
        }
        if (msg && typeof msg.type === 'string') {
          handleServerMessage(msg.type, msg.payload || {});
        }
      };

      ws.onerror = function () {
        if (!settled) {
          settled = true;
          state.wsConnectingPromise = null;
          reject(new Error('无法连接到对战服务器'));
        }
      };

      ws.onclose = function () {
        clearInterval(state.heartbeatTimer);
        state.heartbeatTimer = null;
        if (state.ws === ws) {
          state.ws = null;
        }
        if (!settled) {
          settled = true;
          state.wsConnectingPromise = null;
          reject(new Error('连接已关闭'));
        }
        if (!state.manualClose && state.mode === 'online' && state.roomCode && state.playerToken) {
          scheduleWsReconnect();
        }
      };
    });

    return state.wsConnectingPromise;
  }

  function scheduleWsReconnect() {
    if (state.reconnectTimer || state.manualClose) {
      return;
    }
    state.reconnectAttempts += 1;
    setConnIndicator('reconnecting');
    var delay = Math.min(4000, 900 * state.reconnectAttempts);
    state.reconnectTimer = setTimeout(function () {
      state.reconnectTimer = null;
      if (state.manualClose || state.mode !== 'online' || !state.roomCode || !state.playerToken) {
        return;
      }
      ensureSocketConnected().then(function () {
        sendWs('reconnect', {
          roomCode: state.roomCode,
          playerToken: state.playerToken
        });
      }).catch(function () {
        if (!state.manualClose && state.mode === 'online' && state.roomCode) {
          scheduleWsReconnect();
        }
      });
    }, delay);
  }

  function sendWs(type, payload) {
    return ensureSocketConnected().then(function (ws) {
      ws.send(JSON.stringify({ type: type, payload: payload || {} }));
    });
  }

  /* ==================== 服务端消息处理 ==================== */

  function getOpponentId() {
    if (Array.isArray(state.players)) {
      for (var i = 0; i < state.players.length; i += 1) {
        if (state.players[i] && state.players[i].id && state.players[i].id !== state.playerId) {
          return state.players[i].id;
        }
      }
    }
    return state.playerId === 'p1' ? 'p2' : 'p1';
  }

  function hasVote(votes, playerId) {
    if (!votes || !playerId) {
      return false;
    }
    if (Array.isArray(votes)) {
      return votes.indexOf(playerId) !== -1;
    }
    if (typeof votes === 'object') {
      return !!votes[playerId];
    }
    return false;
  }

  function handleServerMessage(type, payload) {
    if (type === 'pong') {
      syncServerClock(payload.serverNow);
      return;
    }

    if (type === 'room_joined') {
      if (payload.roomCode && state.roomCode && payload.roomCode !== state.roomCode) {
        resetChatState();
      }
      state.mode = 'online';
      state.autoReconnectingOnBoot = false;
      state.roomCode = payload.roomCode || state.roomCode;
      state.playerId = payload.playerId || state.playerId;
      state.playerToken = payload.playerToken || state.playerToken;
      state.seat = typeof payload.seat === 'number' ? payload.seat : state.seat;
      if (payload.nickname) {
        state.nickname = payload.nickname;
      }
      saveSession();
      updateUrlRoomParam(state.roomCode);
      setConnIndicator('connected');
      showHomeError('');
      return;
    }

    if (type === 'room_state') {
      applyOnlineRoomState(payload);
      return;
    }

    if (type === 'player_ready') {
      if (payload.playerId === state.playerId) {
        state.myReady = true;
      } else {
        state.enemyReady = true;
        showToast('对方已完成布阵');
      }
      if (state.view === 'placing') {
        renderPlacement();
      }
      return;
    }

    if (type === 'auto_placed') {
      if (Array.isArray(payload.planes) && payload.planes.length === 3) {
        state.placedPlanes = clonePlanesArray(payload.planes);
        state.slotDirs = [state.placedPlanes[0].dir, state.placedPlanes[1].dir, state.placedPlanes[2].dir];
        state.myPlanes = clonePlanesArray(payload.planes);
        state.myReady = true;
        showToast('布阵时间到，已自动为你随机布阵', 2800);
        if (state.view === 'placing') {
          renderPlacement();
        }
      }
      return;
    }

    if (type === 'game_start') {
      syncServerClock(payload.serverNow);
      state.status = 'PLAYING';
      state.turn = payload.firstTurn || '';
      state.turnEndsAt = payload.turnEndsAt || (getAlignedNow() + TURN_TIMEOUT_MS);
      state.turnDurationMs = payload.turnDurationMs || TURN_TIMEOUT_MS;
      if (Array.isArray(payload.myPlanes) && payload.myPlanes.length === 3) {
        state.myPlanes = clonePlanesArray(payload.myPlanes);
      } else if (countPlacedPlanes() === 3) {
        state.myPlanes = clonePlanesArray(state.placedPlanes);
      }
      state.myAttacks = {};
      state.enemyAttacks = {};
      state.localFlags = {};
      state.myRemain = 3;
      state.enemyRemain = 3;
      state.lastEnemyKey = '';
      state.lastMyKey = '';
      state.hasUnreadMineHit = false;
      state.mobileBoardTab = 'enemy';
      state.toolMode = 'attack';

      if (payload.autoPlaced) {
        showToast('布阵时间到，已自动布阵并开始对战', 2600);
      }
      playSound('tap');
      setBattleLog(
        state.turn === state.playerId
          ? '对局开始 · 由你先手进攻，请选择敌方空域格点。'
          : '对局开始 · 对方先手，请稍候对方落子。',
        ''
      );
      renderBattleAll();
      switchView('playing');
      return;
    }

    if (type === 'attack_result') {
      syncServerClock(payload.serverNow);
      if (payload.nextTurn !== undefined) {
        state.turn = payload.nextTurn || '';
      }
      if (payload.turnEndsAt !== undefined) {
        state.turnEndsAt = payload.turnEndsAt || 0;
      }
      if (payload.turnDurationMs) {
        state.turnDurationMs = payload.turnDurationMs;
      }
      if (payload.stats) {
        state.stats = payload.stats;
      }

      var key = cellKey(payload.row, payload.col);
      var coord = formatCoord(payload.row, payload.col);
      var res = payload.result;
      var isMyAttack = payload.attackerId === state.playerId;

      if (typeof payload.myRemain === 'number') {
        state.myRemain = payload.myRemain;
      }
      if (typeof payload.enemyRemain === 'number') {
        state.enemyRemain = payload.enemyRemain;
      } else if (typeof payload.remainPlanes === 'number') {
        if (isMyAttack) {
          state.enemyRemain = payload.remainPlanes;
        } else {
          state.myRemain = payload.remainPlanes;
        }
      }

      if (isMyAttack) {
        state.myAttacks[key] = res;
        delete state.localFlags[key];
        state.lastEnemyKey = key;
        if (res === 'MISS') {
          playSound('miss');
          setBattleLog('你侦察了 ' + coord + ' · 未命中。', '');
        } else if (res === 'HIT') {
          playSound('hit');
          setBattleLog('你攻击了 ' + coord + ' · 命中机身。', 'hit');
        } else if (res === 'KILL') {
          playSound('kill');
          setBattleLog('你击毁了 ' + coord + ' 处的敌方机头（不显露机身）。', 'kill');
        }
      } else {
        state.enemyAttacks[key] = res;
        state.lastMyKey = key;
        if (res !== 'MISS' && state.mobileBoardTab !== 'mine') {
          state.hasUnreadMineHit = true;
        }
        if (res === 'MISS') {
          playSound('miss');
          setBattleLog('对方侦察了你的 ' + coord + ' · 未命中。', '');
        } else if (res === 'HIT') {
          playSound('hit');
          setBattleLog('对方命中了你的 ' + coord + ' 机身。', 'hit');
        } else if (res === 'KILL') {
          playSound('kill');
          setBattleLog('对方击毁了你的 ' + coord + ' 机头！', 'kill');
        }
      }

      renderBattleAll();
      return;
    }

    if (type === 'turn_timeout') {
      syncServerClock(payload.serverNow);
      state.turn = payload.nextTurn || state.turn;
      state.turnEndsAt = payload.turnEndsAt || (getAlignedNow() + TURN_TIMEOUT_MS);
      state.turnDurationMs = payload.turnDurationMs || TURN_TIMEOUT_MS;
      playSound('timeout');

      if (payload.skippedPlayerId === state.playerId) {
        showToast('思考超时，本回合已跳过', 2600);
        setBattleLog('你的思考时间已到，本回合已跳过，轮到对方进攻。', '');
      } else {
        showToast('对方思考超时，本回合已跳过，轮到你进攻', 2600);
        setBattleLog('对方思考超时，本回合已跳过，现在轮到你进攻。', '');
      }
      renderBattleHeader();
      return;
    }

    if (type === 'game_over') {
      syncServerClock(payload.serverNow);
      state.status = 'FINISHED';
      state.winnerId = payload.winnerId || '';
      state.winReason = payload.reason || 'ALL_DESTROYED';
      state.allPlanes = payload.allPlanes || null;
      state.stats = payload.stats || state.stats;
      state.rematchVotes = [];

      if (payload.attacks && typeof payload.attacks === 'object') {
        var oppId = getOpponentId();
        if (payload.attacks[state.playerId]) {
          state.myAttacks = cloneAttackMap(payload.attacks[state.playerId]);
        }
        if (payload.attacks[oppId]) {
          state.enemyAttacks = cloneAttackMap(payload.attacks[oppId]);
        }
      }

      enterFinishedView(true);
      return;
    }

    if (type === 'rematch_status') {
      state.rematchVotes = payload.votes || [];
      renderRematchUi();
      return;
    }

    if (type === 'chat_message') {
      appendChatMessage(payload);
      return;
    }

    if (type === 'peer_status') {
      if (payload.playerId && payload.playerId !== state.playerId) {
        if (Array.isArray(state.players)) {
          for (var pi = 0; pi < state.players.length; pi += 1) {
            if (state.players[pi] && state.players[pi].id === payload.playerId) {
              state.players[pi].online = !!payload.online;
              if (payload.left) {
                state.players[pi].left = true;
              }
            }
          }
        }
        updatePeerOnlineUi(!!payload.online, !!payload.left);
        if (payload.left) {
          showToast('对方已离开房间');
          if (state.status === 'FINISHED') {
            renderRematchUi();
          }
        } else if (!payload.online) {
          showToast('对方暂时断开连接，等待重连…');
        } else {
          showToast('对方已重新连接');
          if (state.status === 'FINISHED') {
            renderRematchUi();
          }
        }
      }
      return;
    }

    if (type === 'room_left') {
      resetToHome(true);
      return;
    }

    if (type === 'error') {
      var msg = payload.message || '请求未能完成';
      if (state.autoReconnectingOnBoot) {
        state.autoReconnectingOnBoot = false;
        clearSession();
        state.roomCode = '';
        state.playerToken = '';
        closeSocket(true);
        return;
      }
      if (payload.code === 'RECONNECT_FAILED') {
        resetToHome(true);
        showToast(msg, 2800);
        return;
      }
      if (state.view === 'placing' && payload.code === 'INVALID_PLACEMENT') {
        state.myReady = false;
        renderPlacement();
      }
      if (state.view === 'home') {
        showHomeError(msg);
        if (payload.code === 'DUPLICATE_NICKNAME' || payload.code === 'NICKNAME_REQUIRED') {
          try {
            dom.inputNickname.focus();
          } catch (e) {
            // Ignore focus errors
          }
        }
      } else {
        showToast(msg, 2800);
      }
    }
  }

  function applyOnlineRoomState(data) {
    syncServerClock(data.serverNow);
    state.autoReconnectingOnBoot = false;
    state.mode = 'online';

    var prevStatus = state.status;
    var prevMatch = state.matchNumber;

    state.roomCode = data.roomCode || state.roomCode;
    if (data.myPlayerId) {
      state.playerId = data.myPlayerId;
    }
    state.status = data.status || 'WAITING';
    state.matchNumber = typeof data.matchNumber === 'number' ? data.matchNumber : state.matchNumber;
    state.players = Array.isArray(data.players) ? data.players : state.players;
    state.phaseEndsAt = data.phaseEndsAt || 0;
    state.phaseDurationMs = data.phaseDurationMs || PLACE_TIMEOUT_MS;
    state.turnEndsAt = data.turnEndsAt || 0;
    state.turnDurationMs = data.turnDurationMs || TURN_TIMEOUT_MS;
    state.turn = data.turn || '';
    state.myReady = !!data.myReady;
    state.enemyReady = !!data.enemyReady;
    state.myAttacks = cloneAttackMap(data.myAttacks);
    state.enemyAttacks = cloneAttackMap(data.enemyAttacks);
    state.myRemain = typeof data.myRemain === 'number' ? data.myRemain : 3;
    state.enemyRemain = typeof data.enemyRemain === 'number' ? data.enemyRemain : 3;
    state.winnerId = data.winnerId || '';
    state.winReason = data.winReason || '';
    state.stats = data.stats || null;
    state.rematchVotes = data.rematchVotes || [];
    state.allPlanes = data.allPlanes || null;

    if (Array.isArray(data.myPlanes) && data.myPlanes.length === 3) {
      state.myPlanes = clonePlanesArray(data.myPlanes);
    }

    if (Array.isArray(data.chatMessages)) {
      syncChatHistory(data.chatMessages);
    }

    setConnIndicator('connected');
    updateUrlRoomParam(state.roomCode);
    updateChatVisibility();

    // Sync peer online status
    var oppOnline = true;
    var oppLeft = false;
    for (var i = 0; i < state.players.length; i += 1) {
      var p = state.players[i];
      if (p && p.id !== state.playerId) {
        oppOnline = p.online !== false;
        oppLeft = !!p.left;
      }
    }
    updatePeerOnlineUi(oppOnline, oppLeft);

    if (state.status === 'WAITING') {
      renderWaitingView();
      switchView('waiting');
      return;
    }

    if (state.status === 'PLACING') {
      var isFreshPlacing = prevStatus !== 'PLACING' || prevMatch !== state.matchNumber;
      if (isFreshPlacing) {
        state.localFlags = {};
        state.drag = null;
        if (state.myReady && Array.isArray(data.myPlanes) && data.myPlanes.length === 3) {
          state.placedPlanes = clonePlanesArray(data.myPlanes);
          state.slotDirs = [state.placedPlanes[0].dir, state.placedPlanes[1].dir, state.placedPlanes[2].dir];
        } else {
          state.placedPlanes = [null, null, null];
          state.slotDirs = ['UP', 'UP', 'UP'];
          state.selectedSlot = 0;
        }
      }
      renderPlacement();
      switchView('placing');
      return;
    }

    if (state.status === 'PLAYING') {
      if (prevStatus !== 'PLAYING') {
        state.mobileBoardTab = 'enemy';
        state.hasUnreadMineHit = false;
        setBattleLog(
          state.turn === state.playerId
            ? '轮到你进攻，请选择敌方空域格点。'
            : '等待对方落子中…',
          ''
        );
      }
      renderBattleAll();
      switchView('playing');
      return;
    }

    if (state.status === 'FINISHED') {
      enterFinishedView(prevStatus !== 'FINISHED');
    }
  }

  /* ==================== 等待大厅渲染与复制 ==================== */

  function getInviteUrl() {
    return window.location.origin + window.location.pathname + '?room=' + encodeURIComponent(state.roomCode);
  }

  function renderWaitingView() {
    dom.waitingRoomCode.textContent = state.roomCode || '------';
    dom.waitingInviteUrl.value = getInviteUrl();
    hideEl(dom.waitingLinkBox);
  }

  function copyTextWithFallback(text, successMsg, showLinkFallback) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function' && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () {
        showToast(successMsg);
      }).catch(function () {
        fallbackSelectCopy(text, showLinkFallback);
      });
    } else {
      fallbackSelectCopy(text, showLinkFallback);
    }
  }

  function fallbackSelectCopy(text, showLinkFallback) {
    if (showLinkFallback) {
      dom.waitingInviteUrl.value = text;
      showEl(dom.waitingLinkBox);
      try {
        dom.waitingInviteUrl.focus();
        dom.waitingInviteUrl.select();
        dom.waitingInviteUrl.setSelectionRange(0, text.length);
      } catch (e) {
        // Ignore
      }
      showToast('已选中邀请链接，请按 Ctrl+C 或长按复制', 2800);
      return;
    }
    // Select room code node
    try {
      var range = document.createRange();
      range.selectNodeContents(dom.waitingRoomCode);
      var sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (e2) {
      // Ignore
    }
    showToast('已选中房间码，请按 Ctrl+C 或长按复制', 2600);
  }

  /* ==================== 布阵交互（双人同步 + 单人 AI 共用） ==================== */

  function getOtherPlanes(excludeSlot) {
    var list = [];
    for (var i = 0; i < 3; i += 1) {
      if (i !== excludeSlot && state.placedPlanes[i]) {
        list.push(state.placedPlanes[i]);
      }
    }
    return list;
  }

  function validateCandidate(candidate, excludeSlot) {
    var Rules = getRules();
    if (!Rules || !candidate) {
      return { valid: false, reason: '规则未加载', conflicts: [], outOfBounds: [0] };
    }
    var list = getOtherPlanes(excludeSlot);
    list.push(candidate);
    return Rules.validatePartialPlacement(list);
  }

  function countPlacedPlanes() {
    var n = 0;
    for (var i = 0; i < 3; i += 1) {
      if (state.placedPlanes[i]) {
        n += 1;
      }
    }
    return n;
  }

  function findNextUnplacedSlot(afterSlot) {
    for (var offset = 1; offset <= 3; offset += 1) {
      var idx = (afterSlot + offset) % 3;
      if (!state.placedPlanes[idx]) {
        return idx;
      }
    }
    return afterSlot;
  }

  function findPlaneAtCell(row, col) {
    var Rules = getRules();
    if (!Rules) {
      return -1;
    }
    for (var i = 0; i < 3; i += 1) {
      var p = state.placedPlanes[i];
      if (!p) {
        continue;
      }
      var cells = Rules.getPlaneCells(p);
      for (var j = 0; j < cells.length; j += 1) {
        if (cells[j].row === row && cells[j].col === col) {
          return i;
        }
      }
    }
    return -1;
  }

  function findBestTapPlacement(row, col, preferredDir, slotIdx) {
    var Rules = getRules();
    if (!Rules) {
      return { ok: false, plane: null, validation: null };
    }
    var cand = { row: row, col: col, dir: preferredDir };
    var check = validateCandidate(cand, slotIdx);
    if (check.valid) {
      return { ok: true, plane: cand, validation: check };
    }
    if (check.outOfBounds && check.outOfBounds.length > 0) {
      var dir = preferredDir;
      for (var step = 0; step < 3; step += 1) {
        dir = Rules.rotateDir(dir);
        var alt = { row: row, col: col, dir: dir };
        var altCheck = validateCandidate(alt, slotIdx);
        if (altCheck.valid) {
          return { ok: true, plane: alt, validation: altCheck };
        }
      }
    }
    return { ok: false, plane: cand, validation: check };
  }

  var ROTATE_NUDGES = (function () {
    var out = [[0, 0]];
    for (var d = 1; d <= 3; d += 1) {
      for (var dr = -d; dr <= d; dr += 1) {
        for (var dc = -d; dc <= d; dc += 1) {
          if (Math.abs(dr) + Math.abs(dc) === d) {
            out.push([dr, dc]);
          }
        }
      }
    }
    return out;
  })();

  function rotateSelectedPlane() {
    if (state.myReady) {
      return;
    }
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    var idx = state.selectedSlot;
    var cur = state.placedPlanes[idx];
    if (!cur) {
      state.slotDirs[idx] = Rules.rotateDir(state.slotDirs[idx]);
      playSound('tap');
      renderPlacement();
      return;
    }

    var nextDir = Rules.rotateDir(cur.dir);
    for (var step = 0; step < 3; step += 1) {
      for (var i = 0; i < ROTATE_NUDGES.length; i += 1) {
        var cand = {
          row: cur.row + ROTATE_NUDGES[i][0],
          col: cur.col + ROTATE_NUDGES[i][1],
          dir: nextDir
        };
        if (validateCandidate(cand, idx).valid) {
          state.placedPlanes[idx] = cand;
          state.slotDirs[idx] = cand.dir;
          playSound('tap');
          renderPlacement();
          return;
        }
      }
      nextDir = Rules.rotateDir(nextDir);
    }

    playSound('miss');
    showToast('周围空间不足，请先拖动飞机到空旷处再旋转');
  }

  function randomizePlacement() {
    if (state.myReady) {
      return;
    }
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    var list = Rules.generateRandomPlanes();
    if (Array.isArray(list) && list.length === 3) {
      state.placedPlanes = clonePlanesArray(list);
      state.slotDirs = [list[0].dir, list[1].dir, list[2].dir];
      state.selectedSlot = 0;
      state.drag = null;
      playSound('tap');
      renderPlacement();
    }
  }

  function clearPlacement() {
    if (state.myReady) {
      return;
    }
    state.placedPlanes = [null, null, null];
    state.slotDirs = ['UP', 'UP', 'UP'];
    state.selectedSlot = 0;
    state.drag = null;
    playSound('tap');
    renderPlacement();
  }

  function renderPlacement() {
    var Rules = getRules();
    if (!Rules) {
      return;
    }

    if (state.mode === 'online') {
      dom.placingModeTag.textContent = '房间 ' + state.roomCode;
      dom.placingPeerStatus.textContent = state.enemyReady ? '对方已就绪' : '对方布阵中';
      dom.placingPeerStatus.classList.toggle('is-ready', state.enemyReady);
      dom.btnPlacingLeave.textContent = '退出房间';
    } else {
      dom.placingModeTag.textContent = '单人打电脑';
      dom.placingPeerStatus.textContent = '电脑已就绪';
      dom.placingPeerStatus.classList.add('is-ready');
      dom.btnPlacingLeave.textContent = '返回首页';
    }

    var count = countPlacedPlanes();
    dom.placeProgress.textContent = count + ' / 3';

    var slotButtons = dom.placeSlots.querySelectorAll('.slot-item');
    var slotLabels = [dom.slotStatus0, dom.slotStatus1, dom.slotStatus2];
    for (var s = 0; s < 3; s += 1) {
      var p = state.placedPlanes[s];
      var dir = p ? p.dir : state.slotDirs[s];
      if (slotButtons[s]) {
        slotButtons[s].classList.toggle('is-selected', s === state.selectedSlot && !state.myReady);
        slotButtons[s].classList.toggle('is-placed', !!p);
        slotButtons[s].disabled = state.myReady;
      }
      if (slotLabels[s]) {
        slotLabels[s].textContent = (p ? '已放 ' : '待放 ') + (DIR_ARROW[dir] || '↑');
      }
    }

    dom.placeBoard.classList.toggle('is-locked', state.myReady);
    dom.btnRotate.disabled = state.myReady;
    dom.btnRandom.disabled = state.myReady;
    dom.btnClear.disabled = state.myReady;

    var drag = state.drag;
    var activeDragSlot = drag && drag.moved ? drag.planeIndex : -1;
    var occupied = {};

    for (var pi = 0; pi < 3; pi += 1) {
      if (pi === activeDragSlot) {
        continue;
      }
      var pl = state.placedPlanes[pi];
      if (!pl) {
        continue;
      }
      var pCells = Rules.getPlaneCells(pl);
      for (var j = 0; j < pCells.length; j += 1) {
        if (pCells[j].row >= 0 && pCells[j].row < 10 && pCells[j].col >= 0 && pCells[j].col < 10) {
          occupied[cellKey(pCells[j].row, pCells[j].col)] = {
            planeIndex: pi,
            isHead: pCells[j].isHead,
            dir: pl.dir
          };
        }
      }
    }

    var previewMap = {};
    var conflictSet = {};
    var hasPreview = !!(drag && drag.previewPlane && (drag.moved || drag.isNew));
    if (hasPreview) {
      var prevCells = Rules.getPlaneCells(drag.previewPlane);
      for (var k = 0; k < prevCells.length; k += 1) {
        var pr = prevCells[k].row;
        var pc = prevCells[k].col;
        if (pr >= 0 && pr < 10 && pc >= 0 && pc < 10) {
          var pk = cellKey(pr, pc);
          previewMap[pk] = { isHead: prevCells[k].isHead, dir: drag.previewPlane.dir };
          if (occupied[pk]) {
            conflictSet[pk] = true;
          }
        }
      }
    }

    for (var r = 0; r < 10; r += 1) {
      for (var c = 0; c < 10; c += 1) {
        var el = placeCells[r * 10 + c];
        var key = cellKey(r, c);
        var occ = occupied[key];
        var prev = previewMap[key];

        var cls = 'cell-btn';
        var svg = '';

        if (occ) {
          cls += occ.isHead ? ' is-plane-head' : ' is-plane-body';
          if (occ.isHead) {
            svg = SVG_HEAD[occ.dir] || SVG_HEAD.UP;
          }
          if (occ.planeIndex === state.selectedSlot && !hasPreview && !state.myReady) {
            cls += ' is-selected-plane';
          }
        }

        if (prev) {
          if (conflictSet[key]) {
            cls += ' is-preview-conflict';
            svg = SVG_CONFLICT;
          } else if (drag.previewValid) {
            cls += ' is-preview-valid';
            if (prev.isHead) {
              cls += ' is-preview-head';
              svg = SVG_HEAD[prev.dir] || SVG_HEAD.UP;
            }
          } else {
            cls += ' is-preview-invalid';
            if (prev.isHead) {
              svg = SVG_HEAD[prev.dir] || SVG_HEAD.UP;
            }
          }
        }

        el.className = cls;
        el.innerHTML = svg;
      }
    }

    var allValid = count === 3 && Rules.validatePlacement(state.placedPlanes).valid;
    dom.placeHint.classList.remove('is-error', 'is-ready');

    if (state.myReady) {
      dom.btnSubmitPlanes.disabled = true;
      dom.btnSubmitPlanes.textContent = '已提交阵型';
      showEl(dom.placingWaitNote);
      dom.placeHint.classList.add('is-ready');
      dom.placeHint.textContent = '阵型已锁定，双方均就绪后立即进入对战。';
    } else {
      hideEl(dom.placingWaitNote);
      dom.btnSubmitPlanes.disabled = !allValid;
      dom.btnSubmitPlanes.textContent = state.mode === 'online'
        ? '完成布阵（可提前开始）'
        : '完成布阵，开始对战';

      if (hasPreview && !drag.previewValid) {
        dom.placeHint.classList.add('is-error');
        var v = drag.validation;
        dom.placeHint.textContent = v && v.conflicts && v.conflicts.length > 0
          ? '与另一架飞机重叠，请移至空白格。'
          : '超出 10×10 棋盘边界，请向内微调。';
      } else if (allValid) {
        dom.placeHint.classList.add('is-ready');
        dom.placeHint.textContent = '3 架飞机已布置妥当，可点击下方按钮立即开始。';
      } else {
        dom.placeHint.textContent = '当前选中 ' + (state.selectedSlot + 1) + '号机：点击格点放置，拖动可移动位置。';
      }
    }

    updateCountdownDisplays();
  }

  function getPlaceGridMetrics() {
    var first = placeCells[0].getBoundingClientRect();
    var last = placeCells[99].getBoundingClientRect();
    return {
      left: first.left,
      top: first.top,
      width: Math.max(1, last.right - first.left),
      height: Math.max(1, last.bottom - first.top)
    };
  }

  function pointToCell(clientX, clientY, metrics) {
    return {
      row: Math.floor(((clientY - metrics.top) / metrics.height) * 10),
      col: Math.floor(((clientX - metrics.left) / metrics.width) * 10)
    };
  }

  function onPlacePointerDown(event) {
    if (state.view !== 'placing' || state.myReady) {
      return;
    }
    if (event.button !== undefined && event.button !== 0 && event.pointerType === 'mouse') {
      return;
    }
    var metrics = getPlaceGridMetrics();
    var coord = pointToCell(event.clientX, event.clientY, metrics);
    if (coord.row < 0 || coord.row > 9 || coord.col < 0 || coord.col > 9) {
      return;
    }
    event.preventDefault();

    var hitSlot = findPlaneAtCell(coord.row, coord.col);
    var targetSlot = hitSlot !== -1 ? hitSlot : state.selectedSlot;
    state.selectedSlot = targetSlot;

    var existing = state.placedPlanes[targetSlot];
    var tappingExisting = hitSlot !== -1;
    var offsetRow = tappingExisting && existing ? (coord.row - existing.row) : 0;
    var offsetCol = tappingExisting && existing ? (coord.col - existing.col) : 0;
    var dir = existing ? existing.dir : state.slotDirs[targetSlot];
    var preview = tappingExisting && existing
      ? clonePlane(existing)
      : { row: coord.row, col: coord.col, dir: dir };
    var validation = validateCandidate(preview, targetSlot);

    state.drag = {
      pointerId: event.pointerId,
      metrics: metrics,
      planeIndex: targetSlot,
      isNew: !existing,
      tappingExisting: tappingExisting,
      origPlane: clonePlane(existing),
      offsetRow: offsetRow,
      offsetCol: offsetCol,
      startRow: coord.row,
      startCol: coord.col,
      lastRow: coord.row,
      lastCol: coord.col,
      moved: false,
      previewPlane: preview,
      validation: validation,
      previewValid: !!validation.valid
    };

    if (typeof dom.placeBoard.setPointerCapture === 'function' && event.pointerId !== undefined) {
      try {
        dom.placeBoard.setPointerCapture(event.pointerId);
      } catch (e) {
        // Ignore capture errors
      }
    }

    renderPlacement();
  }

  function onPlacePointerMove(event) {
    var drag = state.drag;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    event.preventDefault();
    var coord = pointToCell(event.clientX, event.clientY, drag.metrics);
    if (coord.row === drag.lastRow && coord.col === drag.lastCol) {
      return;
    }
    drag.lastRow = coord.row;
    drag.lastCol = coord.col;
    if (coord.row !== drag.startRow || coord.col !== drag.startCol) {
      drag.moved = true;
    }

    var dir = drag.origPlane ? drag.origPlane.dir : state.slotDirs[drag.planeIndex];
    drag.previewPlane = {
      row: coord.row - drag.offsetRow,
      col: coord.col - drag.offsetCol,
      dir: dir
    };
    drag.validation = validateCandidate(drag.previewPlane, drag.planeIndex);
    drag.previewValid = !!drag.validation.valid;

    renderPlacement();
  }

  function finishPlacePointer(event, cancelled) {
    var drag = state.drag;
    if (!drag || (event.pointerId !== undefined && event.pointerId !== drag.pointerId)) {
      return;
    }
    if (typeof dom.placeBoard.releasePointerCapture === 'function' && drag.pointerId !== undefined) {
      try {
        dom.placeBoard.releasePointerCapture(drag.pointerId);
      } catch (e) {
        // Ignore
      }
    }
    state.drag = null;

    if (cancelled || state.myReady) {
      renderPlacement();
      return;
    }

    if (drag.moved) {
      if (drag.previewValid && drag.previewPlane) {
        state.placedPlanes[drag.planeIndex] = clonePlane(drag.previewPlane);
        state.slotDirs[drag.planeIndex] = drag.previewPlane.dir;
        playSound('tap');
        if (drag.isNew) {
          state.selectedSlot = findNextUnplacedSlot(drag.planeIndex);
        }
      } else {
        playSound('miss');
        var v = drag.validation;
        showToast(v && v.conflicts && v.conflicts.length > 0 ? '飞机位置冲突，已恢复原位' : '超出边界，已恢复原位');
      }
    } else if (drag.tappingExisting) {
      playSound('tap');
    } else {
      var prefDir = drag.origPlane ? drag.origPlane.dir : state.slotDirs[drag.planeIndex];
      var attempt = findBestTapPlacement(drag.startRow, drag.startCol, prefDir, drag.planeIndex);
      if (attempt.ok && attempt.plane) {
        state.placedPlanes[drag.planeIndex] = clonePlane(attempt.plane);
        state.slotDirs[drag.planeIndex] = attempt.plane.dir;
        playSound('tap');
        if (drag.isNew) {
          state.selectedSlot = findNextUnplacedSlot(drag.planeIndex);
        }
      } else {
        playSound('miss');
        showToast('此处空间不足，请换个位置或点击旋转');
      }
    }

    renderPlacement();
  }

  function submitPlacement() {
    if (state.myReady) {
      return;
    }
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    var check = Rules.validatePlacement(state.placedPlanes);
    if (!check.valid) {
      showToast(check.reason || '请先完成 3 架有效飞机布阵');
      return;
    }
    var planes = clonePlanesArray(state.placedPlanes);
    playSound('tap');

    if (state.mode === 'online') {
      state.myReady = true;
      state.myPlanes = planes;
      renderPlacement();
      sendWs('submit_planes', { planes: planes }).catch(function () {
        state.myReady = false;
        renderPlacement();
        showToast('提交失败，请检查网络后重试');
      });
    } else {
      startAiPlaying(planes);
    }
  }

  /* ==================== 对战界面渲染与交互 ==================== */

  function setBattleLog(text, mood) {
    dom.battleLog.textContent = text;
    dom.battleLog.classList.remove('is-hit', 'is-kill');
    if (mood === 'hit') {
      dom.battleLog.classList.add('is-hit');
    } else if (mood === 'kill') {
      dom.battleLog.classList.add('is-kill');
    }
  }

  function updatePeerOnlineUi(online, left) {
    if (state.mode !== 'online' || (online && !left)) {
      hideEl(dom.peerOnlineBadge);
      return;
    }
    dom.peerOnlineBadge.textContent = left ? '· 对方已离开房间' : '· 对方暂时离线，等待重连';
    showEl(dom.peerOnlineBadge);
  }

  function isMyTurn() {
    return state.status === 'PLAYING' && state.turn === state.playerId;
  }

  function renderBattleHeader() {
    var mine = isMyTurn();
    dom.turnDot.classList.toggle('is-mine', mine);
    dom.turnIndicator.textContent = mine
      ? '轮到你进攻'
      : (state.mode === 'ai' ? '电脑思考中…' : '等待对方落子');
    dom.battleRoomTag.textContent = state.mode === 'online'
      ? ('房间 ' + state.roomCode)
      : '单人打电脑';
    dom.battleRemainEnemy.textContent = state.enemyRemain + ' / 3';
    dom.battleRemainMy.textContent = state.myRemain + ' / 3';
    dom.myBoardSub.textContent = state.mode === 'ai' ? '电脑进攻同步显示' : '对方进攻实时同步';
    updateCountdownDisplays();
  }

  function renderBattleToolAndTabs() {
    dom.btnModeAttack.classList.toggle('is-active', state.toolMode === 'attack');
    dom.btnModeFlag.classList.toggle('is-active', state.toolMode === 'flag');

    var onEnemy = state.mobileBoardTab === 'enemy';
    dom.btnMobileEnemy.classList.toggle('is-active', onEnemy);
    dom.btnMobileEnemy.setAttribute('aria-selected', onEnemy ? 'true' : 'false');
    dom.btnMobileMine.classList.toggle('is-active', !onEnemy);
    dom.btnMobileMine.setAttribute('aria-selected', !onEnemy ? 'true' : 'false');

    dom.panelEnemyBoard.classList.toggle('is-mobile-hidden', !onEnemy);
    dom.panelMyBoard.classList.toggle('is-mobile-hidden', onEnemy);

    if (state.hasUnreadMineHit && onEnemy) {
      showEl(dom.mineHitDot);
    } else {
      hideEl(dom.mineHitDot);
    }
  }

  function renderEnemyBoard() {
    // STRICT ANTI-CHEAT / NO REVEAL ON KILL:
    // Reads ONLY state.myAttacks and state.localFlags — NEVER accesses enemy planes during battle!
    for (var r = 0; r < 10; r += 1) {
      for (var c = 0; c < 10; c += 1) {
        var el = enemyCells[r * 10 + c];
        var key = cellKey(r, c);
        var atk = hasOwn(state.myAttacks, key) ? state.myAttacks[key] : '';
        var flagged = !!state.localFlags[key];

        var cls = 'cell-btn';
        var svg = '';

        if (atk === 'MISS') {
          cls += ' cell-miss';
          svg = SVG_MISS;
        } else if (atk === 'HIT') {
          cls += ' cell-hit';
          svg = SVG_HIT;
        } else if (atk === 'KILL') {
          cls += ' cell-kill';
          svg = SVG_KILL;
        } else if (flagged) {
          cls += ' cell-flag';
          svg = MARK_O_HTML;
        }

        if (state.lastEnemyKey === key) {
          cls += ' is-latest';
        }

        el.className = cls;
        el.innerHTML = svg;
      }
    }
  }

  function renderMyDefenseBoard() {
    renderRevealedGrid(myCells, state.myPlanes, state.enemyAttacks, state.lastMyKey);
  }

  function renderBattleAll() {
    renderBattleHeader();
    renderBattleToolAndTabs();
    renderEnemyBoard();
    renderMyDefenseBoard();
  }

  function findEnemyBoardCell(event) {
    var target = event.target;
    while (target && target !== dom.enemyBoard && !target.classList.contains('cell-btn')) {
      target = target.parentNode;
    }
    if (!target || target === dom.enemyBoard) {
      return null;
    }
    var row = parseInt(target.getAttribute('data-row'), 10);
    var col = parseInt(target.getAttribute('data-col'), 10);
    if (isNaN(row) || isNaN(col)) {
      return null;
    }
    return { row: row, col: col };
  }

  function toggleLocalMark(row, col) {
    if (state.status !== 'PLAYING') {
      return;
    }
    var key = cellKey(row, col);
    if (hasOwn(state.myAttacks, key)) {
      return;
    }
    if (state.localFlags[key]) {
      delete state.localFlags[key];
    } else {
      state.localFlags[key] = true;
    }
    playSound('tap');
    renderEnemyBoard();
  }

  function onEnemyBoardContextMenu(event) {
    if (state.status !== 'PLAYING') {
      return;
    }
    event.preventDefault();
    var cell = findEnemyBoardCell(event);
    if (!cell) {
      return;
    }
    toggleLocalMark(cell.row, cell.col);
  }

  function onEnemyBoardClick(event) {
    if (state.status !== 'PLAYING') {
      return;
    }
    var cell = findEnemyBoardCell(event);
    if (!cell) {
      return;
    }
    var row = cell.row;
    var col = cell.col;
    var key = cellKey(row, col);
    var alreadyAttacked = hasOwn(state.myAttacks, key);

    if (state.toolMode === 'flag') {
      toggleLocalMark(row, col);
      return;
    }

    // Attack mode
    if (!isMyTurn()) {
      showToast(state.mode === 'ai' ? '请等待电脑完成本回合' : '当前是对方回合，请稍候');
      return;
    }
    if (alreadyAttacked) {
      return;
    }

    if (state.mode === 'online') {
      sendWs('attack', { row: row, col: col }).catch(function () {
        showToast('网络不稳定，请稍后重试');
      });
    } else {
      handleAiModePlayerAttack(row, col);
    }
  }

  /* ==================== 倒计时刷新 ==================== */

  function updateCountdownDisplays() {
    var now = getAlignedNow();

    if (state.view === 'placing' && state.status === 'PLACING') {
      var remainPlace = Math.max(0, state.phaseEndsAt - now);
      dom.placingTimer.textContent = formatTimer(remainPlace);
      dom.placingTimer.classList.toggle('is-warning', remainPlace <= 15000);

      if (state.mode === 'ai' && remainPlace <= 0 && !state.myReady) {
        handleAiPlacementTimeout();
      }
    }

    if (state.view === 'playing' && state.status === 'PLAYING') {
      var total = state.turnDurationMs || TURN_TIMEOUT_MS;
      var remainTurn = Math.max(0, state.turnEndsAt - now);
      var pct = Math.max(0, Math.min(100, (remainTurn / total) * 100));
      var warning = remainTurn <= 10000;
      var mine = isMyTurn();

      dom.turnTimer.textContent = formatTimer(remainTurn);
      dom.turnTimer.classList.toggle('is-warning', warning);
      if (dom.turnTimer.parentNode && dom.turnTimer.parentNode.classList) {
        dom.turnTimer.parentNode.classList.toggle('is-warning', warning);
      }

      dom.turnProgressBar.style.width = pct.toFixed(1) + '%';
      dom.turnProgressBar.classList.toggle('is-warning', warning);
      dom.turnProgressBar.classList.toggle('is-waiting', !mine && !warning);

      if (state.mode === 'ai' && mine && remainTurn <= 0) {
        handleAiPlayerTurnTimeout();
      }
    }
  }

  /* ==================== 终局结算与双棋盘复盘 ==================== */

  function isOpponentGone() {
    if (state.winReason === 'OPPONENT_LEFT' || state.winReason === 'OPPONENT_DISCONNECTED') {
      return true;
    }
    if (Array.isArray(state.players)) {
      for (var i = 0; i < state.players.length; i += 1) {
        var p = state.players[i];
        if (p && p.id !== state.playerId && p.left) {
          return true;
        }
      }
    }
    return false;
  }

  function renderRematchUi() {
    if (state.mode === 'ai') {
      dom.btnRematch.disabled = false;
      dom.btnRematch.textContent = '再来一局';
      hideEl(dom.rematchHint);
      return;
    }

    if (isOpponentGone()) {
      dom.btnRematch.disabled = true;
      dom.btnRematch.textContent = '对方已离开房间';
      dom.rematchHint.textContent = '对方已离开当前房间，可返回首页开启新对局。';
      showEl(dom.rematchHint);
      return;
    }

    var myVoted = hasVote(state.rematchVotes, state.playerId);
    var oppVoted = hasVote(state.rematchVotes, getOpponentId());

    if (myVoted) {
      dom.btnRematch.disabled = true;
      dom.btnRematch.textContent = '已请求，等待对方同意…';
      dom.rematchHint.textContent = '对方确认后将立即进入下一局布阵。';
      showEl(dom.rematchHint);
    } else {
      dom.btnRematch.disabled = false;
      dom.btnRematch.textContent = oppVoted ? '同意再来一局' : '再来一局';
      if (oppVoted) {
        dom.rematchHint.textContent = '对方邀请再来一局！';
        showEl(dom.rematchHint);
      } else {
        hideEl(dom.rematchHint);
      }
    }
  }

  function enterFinishedView(shouldCelebrate) {
    var won = state.winnerId === state.playerId;

    dom.resultHeaderCard.classList.toggle('is-loss', !won);
    dom.resultTitle.textContent = won ? '胜利' : '惜败';

    if (state.winReason === 'OPPONENT_LEFT') {
      dom.resultReason.textContent = won ? '对方已离开房间，本局判你获胜' : '你已离开房间';
    } else if (state.winReason === 'OPPONENT_DISCONNECTED') {
      dom.resultReason.textContent = won ? '对方长时间断线未重连，本局判你获胜' : '连接中断超时';
    } else {
      dom.resultReason.textContent = won
        ? '成功击毁对方全部 3 个机头'
        : (state.mode === 'ai' ? '电脑先击毁了你的全部 3 个机头' : '对方先击毁了你的全部 3 个机头');
    }

    var myStats = computeAttackStats(state.myAttacks);
    var enemyStats = computeAttackStats(state.enemyAttacks);
    dom.statMyShots.textContent = String(myStats.shots);
    dom.statMyAcc.textContent = myStats.accuracy;
    dom.statEnemyShots.textContent = String(enemyStats.shots);
    dom.statEnemyAcc.textContent = enemyStats.accuracy;

    // Resolve full planes for both boards
    var enemyFullPlanes = [];
    var myFullPlanes = state.myPlanes;
    if (state.mode === 'ai') {
      enemyFullPlanes = state.enemyPlanesAi;
    } else if (state.allPlanes && typeof state.allPlanes === 'object') {
      var oppId = getOpponentId();
      if (Array.isArray(state.allPlanes[oppId])) {
        enemyFullPlanes = state.allPlanes[oppId];
      }
      if (Array.isArray(state.allPlanes[state.playerId])) {
        myFullPlanes = state.allPlanes[state.playerId];
      }
    }

    renderRevealedGrid(replayEnemyCells, enemyFullPlanes, state.myAttacks, '');
    renderRevealedGrid(replayMyCells, myFullPlanes, state.enemyAttacks, '');
    renderRematchUi();

    switchView('finished');

    if (shouldCelebrate && !state.hasPlayedCelebration) {
      state.hasPlayedCelebration = true;
      playSound(won ? 'win' : 'lose');
      startCelebration(won);
    }
  }

  /* ==================== 单人 AI 模式（同规则同计时） ==================== */

  function clearAiTimer() {
    if (state.aiThinkTimer) {
      clearTimeout(state.aiThinkTimer);
      state.aiThinkTimer = null;
    }
  }

  function startAiPlacing() {
    closeSocket(true);
    clearSession();
    updateUrlRoomParam('');
    clearAiTimer();

    state.aiSessionId += 1;
    state.mode = 'ai';
    state.roomCode = '';
    resetChatState();
    state.playerId = 'p1';
    state.status = 'PLACING';
    state.myReady = false;
    state.enemyReady = true;
    state.placedPlanes = [null, null, null];
    state.slotDirs = ['UP', 'UP', 'UP'];
    state.selectedSlot = 0;
    state.drag = null;
    state.phaseDurationMs = PLACE_TIMEOUT_MS;
    state.phaseEndsAt = Date.now() + PLACE_TIMEOUT_MS;

    renderPlacement();
    switchView('placing');
  }

  function handleAiPlacementTimeout() {
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    var planes = countPlacedPlanes() === 3 && Rules.validatePlacement(state.placedPlanes).valid
      ? clonePlanesArray(state.placedPlanes)
      : Rules.generateRandomPlanes();
    state.placedPlanes = clonePlanesArray(planes);
    showToast('布阵时间到，系统已为你自动布阵并开始对战', 2600);
    startAiPlaying(planes);
  }

  function startAiPlaying(playerPlanes) {
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    clearAiTimer();
    state.aiSessionId += 1;
    state.myReady = true;
    state.status = 'PLAYING';
    state.myPlanes = clonePlanesArray(playerPlanes);
    state.enemyPlanesAi = Rules.generateRandomPlanes();
    state.myAttacks = {};
    state.enemyAttacks = {};
    state.localFlags = {};
    state.myRemain = 3;
    state.enemyRemain = 3;
    state.lastEnemyKey = '';
    state.lastMyKey = '';
    state.hasUnreadMineHit = false;
    state.mobileBoardTab = 'enemy';
    state.toolMode = 'attack';
    state.turn = 'p1';
    state.turnDurationMs = TURN_TIMEOUT_MS;
    state.turnEndsAt = Date.now() + TURN_TIMEOUT_MS;

    setBattleLog('对局开始 · 电脑已隐藏 3 架飞机，由你先手侦察。', '');
    renderBattleAll();
    switchView('playing');
  }

  function handleAiModePlayerAttack(row, col) {
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    var res = Rules.evaluateAttack(state.enemyPlanesAi, row, col, state.myAttacks);
    if (!res || !res.valid) {
      return;
    }
    var key = cellKey(row, col);
    var coord = formatCoord(row, col);
    state.myAttacks[key] = res.result;
    delete state.localFlags[key];
    state.lastEnemyKey = key;

    var destroyed = Rules.countDestroyedHeads(state.enemyPlanesAi, state.myAttacks);
    state.enemyRemain = Math.max(0, Rules.PLANE_COUNT - destroyed);

    if (res.result === 'MISS') {
      playSound('miss');
      setBattleLog('你侦察了 ' + coord + ' · 未命中。', '');
    } else if (res.result === 'HIT') {
      playSound('hit');
      setBattleLog('你攻击了 ' + coord + ' · 命中机身。', 'hit');
    } else if (res.result === 'KILL') {
      playSound('kill');
      setBattleLog('你击毁了 ' + coord + ' 处的敌方机头（不显露机身）。', 'kill');
    }

    if (destroyed >= Rules.PLANE_COUNT) {
      state.status = 'FINISHED';
      state.winnerId = 'p1';
      state.winReason = 'ALL_DESTROYED';
      renderBattleAll();
      var sid = state.aiSessionId;
      state.aiThinkTimer = setTimeout(function () {
        if (sid === state.aiSessionId && state.mode === 'ai') {
          enterFinishedView(true);
        }
      }, 480);
      return;
    }

    scheduleAiMove();
  }

  function handleAiPlayerTurnTimeout() {
    playSound('timeout');
    showToast('思考超时，本回合已跳过', 2400);
    setBattleLog('你的思考时间已到，本回合已跳过，轮到电脑进攻。', '');
    scheduleAiMove();
  }

  function scheduleAiMove() {
    var Rules = getRules();
    if (!Rules) {
      return;
    }
    clearAiTimer();
    state.turn = 'ai';
    state.turnEndsAt = Date.now() + TURN_TIMEOUT_MS;
    renderBattleAll();

    var sid = state.aiSessionId;
    state.aiThinkTimer = setTimeout(function () {
      state.aiThinkTimer = null;
      if (sid !== state.aiSessionId || state.mode !== 'ai' || state.status !== 'PLAYING') {
        return;
      }

      var move = Rules.chooseAiAttack(state.enemyAttacks);
      if (!move) {
        state.turn = 'p1';
        state.turnEndsAt = Date.now() + TURN_TIMEOUT_MS;
        renderBattleAll();
        return;
      }

      var aiRes = Rules.evaluateAttack(state.myPlanes, move.row, move.col, state.enemyAttacks);
      if (!aiRes || !aiRes.valid) {
        state.turn = 'p1';
        state.turnEndsAt = Date.now() + TURN_TIMEOUT_MS;
        renderBattleAll();
        return;
      }

      var key = cellKey(move.row, move.col);
      var coord = formatCoord(move.row, move.col);
      state.enemyAttacks[key] = aiRes.result;
      state.lastMyKey = key;

      var myDestroyed = Rules.countDestroyedHeads(state.myPlanes, state.enemyAttacks);
      state.myRemain = Math.max(0, Rules.PLANE_COUNT - myDestroyed);

      if (aiRes.result !== 'MISS' && state.mobileBoardTab !== 'mine') {
        state.hasUnreadMineHit = true;
      }

      if (aiRes.result === 'MISS') {
        playSound('miss');
        setBattleLog('电脑侦察了你的 ' + coord + ' · 未命中。', '');
      } else if (aiRes.result === 'HIT') {
        playSound('hit');
        setBattleLog('电脑命中了你的 ' + coord + ' 机身。', 'hit');
      } else if (aiRes.result === 'KILL') {
        playSound('kill');
        setBattleLog('电脑击毁了你的 ' + coord + ' 机头！', 'kill');
      }

      if (myDestroyed >= Rules.PLANE_COUNT) {
        state.status = 'FINISHED';
        state.winnerId = 'ai';
        state.winReason = 'ALL_DESTROYED';
        renderBattleAll();
        state.aiThinkTimer = setTimeout(function () {
          if (sid === state.aiSessionId && state.mode === 'ai') {
            enterFinishedView(true);
          }
        }, 520);
        return;
      }

      state.turn = 'p1';
      state.turnEndsAt = Date.now() + TURN_TIMEOUT_MS;
      renderBattleAll();
    }, 520);
  }

  /* ==================== 离开房间与首页重置 ==================== */

  function leaveCurrentGame() {
    var wsToLeave = (state.mode === 'online' && state.ws && state.ws.readyState === WebSocket.OPEN && state.roomCode)
      ? state.ws
      : null;
    if (wsToLeave) {
      try {
        wsToLeave.send(JSON.stringify({ type: 'leave_room', payload: {} }));
      } catch (e) {
        // Ignore send errors
      }
      wsToLeave.onopen = null;
      wsToLeave.onmessage = null;
      wsToLeave.onerror = null;
      wsToLeave.onclose = null;
      state.ws = null;
      setTimeout(function () {
        try {
          wsToLeave.close();
        } catch (e2) {
          // Ignore close errors
        }
      }, 150);
    }
    resetToHome(true);
  }

  function resetToHome(clearUrl) {
    clearAiTimer();
    state.aiSessionId += 1;
    closeSocket(true);
    clearSession();
    state.roomCode = '';
    state.playerId = '';
    state.playerToken = '';
    state.status = 'IDLE';
    state.myReady = false;
    state.enemyReady = false;
    state.allPlanes = null;
    state.rematchVotes = [];
    resetChatState();
    if (clearUrl) {
      updateUrlRoomParam('');
    }
    hideEl(dom.modalConfirm);
    showHomeError('');
    switchView('home');
  }

  function requestLeaveWithConfirm(desc) {
    if (state.view === 'home' || state.view === 'finished' || state.view === 'waiting') {
      leaveCurrentGame();
      return;
    }
    dom.modalConfirmDesc.textContent = desc || '离开后当前对局进度将不会保留，确定要返回首页吗？';
    showEl(dom.modalConfirm);
  }

  /* ==================== 事件绑定 ==================== */

  function bindEvents() {
    dom.btnBrandHome.addEventListener('click', function () {
      if (state.view === 'home') {
        return;
      }
      requestLeaveWithConfirm('要离开当前对局并返回首页吗？');
    });

    dom.btnRules.addEventListener('click', function () {
      playSound('tap');
      showEl(dom.modalRules);
    });

    dom.btnRulesClose.addEventListener('click', function () {
      hideEl(dom.modalRules);
    });

    dom.modalRules.addEventListener('click', function (event) {
      if (event.target === dom.modalRules) {
        hideEl(dom.modalRules);
      }
    });

    dom.btnSound.addEventListener('click', function () {
      soundEnabled = !soundEnabled;
      saveSoundPref();
      updateSoundUi();
      if (soundEnabled) {
        playSound('tap');
      }
      showToast(soundEnabled ? '已开启音效' : '已关闭音效', 1400);
    });

    // Home
    dom.inputRoomCode.addEventListener('input', function () {
      var clean = normalizeRoomCode(dom.inputRoomCode.value);
      if (dom.inputRoomCode.value !== clean) {
        dom.inputRoomCode.value = clean;
      }
      showHomeError('');
    });

    dom.inputRoomCode.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        dom.btnJoinOrCreate.click();
      }
    });

    dom.inputNickname.addEventListener('input', function () {
      showHomeError('');
    });

    dom.inputNickname.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        dom.btnJoinOrCreate.click();
      }
    });

    dom.btnJoinOrCreate.addEventListener('click', function () {
      var code = normalizeRoomCode(dom.inputRoomCode.value);
      var rawNickname = (dom.inputNickname.value || '').trim();
      var nickname = Array.from(rawNickname).slice(0, NICKNAME_MAX_CHARS).join('');
      if (code.length !== 6) {
        showHomeError('请输入完整的 6 位字母或数字房间码');
        dom.inputRoomCode.focus();
        return;
      }
      if (!nickname) {
        showHomeError('请先填写你的称呼');
        dom.inputNickname.focus();
        return;
      }
      showHomeError('');
      playSound('tap');
      state.mode = 'online';
      state.nickname = nickname;
      sendWs('join_or_create', { roomCode: code, nickname: nickname }).catch(function () {
        showHomeError('连接服务器失败，请确认服务已启动后重试');
      });
    });

    dom.btnAiMode.addEventListener('click', function () {
      playSound('tap');
      startAiPlacing();
    });

    // Waiting lobby
    dom.btnCopyLink.addEventListener('click', function () {
      playSound('tap');
      copyTextWithFallback(getInviteUrl(), '已复制邀请链接，发给好友即可直接加入', true);
    });

    dom.btnCopyCode.addEventListener('click', function () {
      playSound('tap');
      copyTextWithFallback(state.roomCode, '已复制房间码 ' + state.roomCode, false);
    });

    dom.btnLeaveWaiting.addEventListener('click', function () {
      playSound('tap');
      leaveCurrentGame();
    });

    // Placing
    dom.placeSlots.addEventListener('click', function (event) {
      if (state.myReady) {
        return;
      }
      var btn = event.target;
      while (btn && btn !== dom.placeSlots && !btn.getAttribute('data-slot')) {
        btn = btn.parentNode;
      }
      if (!btn || btn === dom.placeSlots) {
        return;
      }
      var idx = parseInt(btn.getAttribute('data-slot'), 10);
      if (!isNaN(idx) && idx >= 0 && idx < 3) {
        state.selectedSlot = idx;
        playSound('tap');
        renderPlacement();
      }
    });

    dom.placeBoard.addEventListener('pointerdown', onPlacePointerDown);
    dom.placeBoard.addEventListener('pointermove', onPlacePointerMove);
    dom.placeBoard.addEventListener('pointerup', function (e) {
      finishPlacePointer(e, false);
    });
    dom.placeBoard.addEventListener('pointercancel', function (e) {
      finishPlacePointer(e, true);
    });

    dom.btnRotate.addEventListener('click', rotateSelectedPlane);
    dom.btnRandom.addEventListener('click', randomizePlacement);
    dom.btnClear.addEventListener('click', clearPlacement);
    dom.btnSubmitPlanes.addEventListener('click', submitPlacement);
    dom.btnPlacingLeave.addEventListener('click', function () {
      requestLeaveWithConfirm('正在布阵中，确定要退出当前房间吗？');
    });

    // Playing
    dom.enemyBoard.addEventListener('click', onEnemyBoardClick);
    dom.enemyBoard.addEventListener('contextmenu', onEnemyBoardContextMenu);

    dom.btnModeAttack.addEventListener('click', function () {
      state.toolMode = 'attack';
      playSound('tap');
      renderBattleToolAndTabs();
    });

    dom.btnModeFlag.addEventListener('click', function () {
      state.toolMode = 'flag';
      playSound('tap');
      renderBattleToolAndTabs();
    });

    dom.btnMobileEnemy.addEventListener('click', function () {
      state.mobileBoardTab = 'enemy';
      playSound('tap');
      renderBattleToolAndTabs();
    });

    dom.btnMobileMine.addEventListener('click', function () {
      state.mobileBoardTab = 'mine';
      state.hasUnreadMineHit = false;
      playSound('tap');
      renderBattleToolAndTabs();
    });

    dom.btnBattleLeave.addEventListener('click', function () {
      requestLeaveWithConfirm('对局仍在进行中，离开将结束本局，确定退出吗？');
    });

    // Finished
    dom.btnRematch.addEventListener('click', function () {
      playSound('tap');
      if (state.mode === 'ai') {
        startAiPlacing();
        return;
      }
      sendWs('rematch', {}).catch(function () {
        showToast('发送再来一局请求失败，请重试');
      });
    });

    dom.btnResultHome.addEventListener('click', function () {
      playSound('tap');
      leaveCurrentGame();
    });

    // Confirm modal
    dom.btnConfirmCancel.addEventListener('click', function () {
      hideEl(dom.modalConfirm);
    });

    dom.btnConfirmOk.addEventListener('click', function () {
      hideEl(dom.modalConfirm);
      leaveCurrentGame();
    });

    dom.modalConfirm.addEventListener('click', function (event) {
      if (event.target === dom.modalConfirm) {
        hideEl(dom.modalConfirm);
      }
    });

    // Online chat widget
    dom.btnChatToggle.addEventListener('click', function () {
      playSound('tap');
      toggleChatPanel();
    });

    dom.btnChatClose.addEventListener('click', function () {
      closeChatPanel();
    });

    dom.chatPreview.addEventListener('click', function () {
      playSound('tap');
      openChatPanel();
    });

    dom.chatInput.addEventListener('input', updateChatComposer);

    dom.chatInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter' && !event.isComposing) {
        event.preventDefault();
        submitChatMessage();
      }
    });

    dom.btnChatSend.addEventListener('click', function () {
      submitChatMessage();
    });

    dom.btnChatStickers.addEventListener('click', function () {
      playSound('tap');
      toggleStickerTray();
    });

    dom.chatStickerTray.addEventListener('click', function (event) {
      var btn = event.target;
      while (btn && btn !== dom.chatStickerTray && !btn.getAttribute('data-sticker-id')) {
        btn = btn.parentNode;
      }
      if (!btn || btn === dom.chatStickerTray) {
        return;
      }
      var stickerId = btn.getAttribute('data-sticker-id');
      if (stickerId) {
        sendStickerMessage(stickerId);
      }
    });
  }

  /* ==================== 启动初始化 ==================== */

  function boot() {
    loadSoundPref();
    cacheDom();
    updateSoundUi();

    placeCells = buildBoardGrid(dom.placeBoard, '布阵');
    enemyCells = buildBoardGrid(dom.enemyBoard, '敌方空域');
    myCells = buildBoardGrid(dom.myBoard, '我方阵地');
    replayEnemyCells = buildBoardGrid(dom.replayEnemyBoard, '敌方复盘');
    replayMyCells = buildBoardGrid(dom.replayMyBoard, '我方复盘');

    bindEvents();
    buildStickerTray();
    renderChatList();
    updateChatComposer();

    // Start single lightweight countdown tick
    tickInterval = setInterval(updateCountdownDisplays, 200);

    // Check URL ?room=XXXXXX and sessionStorage reconnect
    var urlRoom = '';
    try {
      var params = new URLSearchParams(window.location.search);
      urlRoom = normalizeRoomCode(params.get('room') || '');
    } catch (e) {
      urlRoom = '';
    }

    if (urlRoom) {
      dom.inputRoomCode.value = urlRoom;
    }

    var saved = loadSession();
    if (saved && saved.roomCode && saved.playerToken && (!urlRoom || urlRoom === saved.roomCode)) {
      state.mode = 'online';
      state.roomCode = saved.roomCode;
      state.playerToken = saved.playerToken;
      state.nickname = saved.nickname || '';
      state.autoReconnectingOnBoot = true;
      if (state.nickname) {
        dom.inputNickname.value = state.nickname;
      }
      sendWs('reconnect', {
        roomCode: saved.roomCode,
        playerToken: saved.playerToken
      }).catch(function () {
        state.autoReconnectingOnBoot = false;
        setConnIndicator('hidden');
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
