// Overlay replacement for 奇岩版天堂/website/js/protocol.js
//
// Keeps the L1Connection surface the shipped client expects (on/emit handler
// lists, the `loginArg`/`loginTail`/`account` fields and every wire method it
// calls) but, instead of encrypting packets for a remote server, bridges the
// connection to the in-process local engine. Wire methods either forward to
// the engine or are harmless stubs returning false.

import { createEngine } from './local-server/engine.js';

// Engine creation options that may also be supplied at the top level.
const PASSTHROUGH_OPTIONS = [
  'data',
  'indexes',
  'storage',
  'rng',
  'now',
  'autoTick',
  'base',
  'fetchImpl',
];

const MAX_PENDING_CALLS = 256;

const clockNow = () =>
  typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();

// Methods implemented by the local engine; calls are forwarded verbatim.
const ENGINE_METHODS = [
  // session
  'clientVersion',
  'login',
  'commonClick',
  'createChar',
  'deleteChar',
  'enterWorld',
  'changeChar',
  'webLogout',
  'restart',
  'hello',
  'keepAlive',
  'mapLoaded',
  // world
  'move',
  'stepToward',
  'changeHeading',
  'attack',
  'useSkill',
  'enterPortal',
  'webTeleport',
  'teleportTo',
  'mapNpcs',
  'populateMap',
  'pickUp',
  'pickUpObject',
  'dropItem',
  'deleteItem',
  'useItem',
  'useItemById',
  'invIds',
  // inventory / auto
  'enhanceBatch',
  'gmItem',
  'autoToggle',
  'autoSettings',
  'autoState',
  'autoFocus',
  'autoPing',
  'autoLogReset',
  'autoLog',
  // NPC
  'npcTalk',
  'npcAction',
  'npcAmount',
  'npcResult',
  // bookmarks / chat / tick / lifecycle
  'addBookmark',
  'bookmarkColor',
  'deleteBookmark',
  'chat',
  'tick',
  'save',
  'allocId',
  'stop',
];

// Wire methods the client may call that have no local simulation. Stubs return
// false so guarded call sites such as `go.xxx && go.xxx()` stay quiet.
const NOOP_METHODS = [
  // original L1Connection wire protocol
  'whisper',
  'taxRate',
  'clanHist',
  'petCollars',
  'toPlayer',
  'adminBy',
  'admin',
  'boxOpenAll',
  'compSettings',
  'compDismiss',
  'compGear',
  'compEquip',
  'compUnequip',
  'compList',
  'petSettings',
  'compFeed',
  'createClan',
  'leaveClan',
  'banClan',
  'clanRank',
  'title',
  'clanInfo',
  'clanWhLog',
  'clanApply',
  'clanWar',
  'emblemReq',
  'emblemUpload',
  'craftList',
  'craftMake',
  'offlineLog',
  'deathResList',
  'deathResBuy',
  'autoBuyResume',
  'sellQuery',
  'signin',
  'ranking',
  'tutorial',
  'dollRegister',
  'dollUnregister',
  'dollWear',
  'dollUnwear',
  'dollOpenBag',
  'dollOpenBox',
  'dollOpenBag2',
  'dollSynth',
  'dollReroll',
  'dollBuy',
  'sellItem',
  'trialClaim',
  'learnMagicList',
  'learnMagic',
  'learnAllMagic',
  'partyInvite',
  'partyLeader',
  'partyLeave',
  'partyBan',
  'top1Title',
  'top1List',
  'top1Show',
  'marketBrowse',
  'marketDetail',
  'marketList',
  'marketBuy',
  'marketCancel',
  'marketMine',
  'marketClaims',
  'marketClaim',
  'marketSummary',
  'marketPrice',
  'marketHistory',
  'dtrade',
  'mail',
  'mailWrite',
  'classChange',
  'charReset',
  'mall',
  'itemLock',
  'build',
  'callGo',
  'pumpkin',
  'treasure',
  'treasureFast',
  'race',
  'raceCash',
  'push',
  'warnAck',
  'arrowPickClear',
  'arrowPickOthers',
  'clanNotice',
  'clanBlock',
  'clanFoe',
  'clanRecruit',
  'gearSet',
  'support',
  'prefsLoad',
  'prefsSave',
  'inviteHello',
  'inviteBind',
  'inviteClaim',
  'inviteState',
  'promo',
  'expBreak',
  'daily',
  'xmas',
  'bless',
  'dollGift',
  'dollSwap',
  'highpet',
  'feud',
  'castleAdmin',
  'mateBuff',
  'exclude',
  'friend',
  'who',
  'partyRecruit',
  'partyBuff',
  'toiBook',
  'huntDex',
  'collect',
  'silh',
  'bringStone',
  'monthCard',
  'raiseAttr',
  'answer',
  'trade',
  'tradeAdd',
  'tradeOk',
  'tradeCancel',
  // extra names older overlays / main.js probes for
  'manager',
  'focus',
  'tradeChat',
  'summon',
  'teleport',
  'town',
  'server',
  'guild',
];

export class L1Connection {
  constructor(send, options = {}) {
    this._send = typeof send === 'function' ? send : () => {};
    this.options = options || {};
    this.handlers = Object.create(null);

    this.engine = null;
    this.ready = false;

    // Fields main.js reads directly from the connection object.
    this.account = '';
    this.loginArg = undefined;
    this.loginTail = '';
    this.rxAt = 0;

    this._pending = [];
    this._closed = false;
    this._booted = false;

    // Never emit synchronously: main.js registers its handlers right after
    // `new L1Connection(...)` and relies on 'init' arriving later.
    queueMicrotask(async () => {
      try {
        if (this._closed) return;
        const opts = this.options || {};
        let engine = opts.engine || null;
        if (!engine) {
          const engineOptions = { ...(opts.engineOptions || {}) };
          for (const key of PASSTHROUGH_OPTIONS) {
            if (engineOptions[key] === undefined && opts[key] !== undefined) {
              engineOptions[key] = opts[key];
            }
          }
          engineOptions.emit = (event, payload) => this.emit(event, payload);
          engine = await createEngine(engineOptions);
        }
        if (!engine) throw new Error('local engine unavailable');
        if (this._closed) {
          this._stopEngine(engine);
          return;
        }
        this.engine = engine;
        // From now on engine events flow through this connection.
        engine.emit = (event, payload) => this.emit(event, payload);
        this.ready = true;
        this._booted = true;
        this._flushPending();
        this.emit('init');
      } catch (error) {
        this._pending.length = 0;
        this.ready = false;
        this.emit('error', error);
      }
    });
  }

  on(event, fn) {
    if (typeof fn !== 'function') return this;
    const key = String(event);
    const list = this.handlers[key] || (this.handlers[key] = []);
    list.push(fn);
    return this;
  }

  emit(event, data) {
    this.rxAt = clockNow();
    const list = this.handlers[event];
    if (list) {
      for (const fn of list.slice()) {
        try {
          fn(data);
        } catch (error) {
          // A broken handler must not stop later handlers or escape upward.
        }
      }
    }
    // Wildcard handlers observe every event as (event, payload).
    if (event !== '*') {
      const wild = this.handlers['*'];
      if (wild) {
        for (const fn of wild.slice()) {
          try {
            fn(event, data);
          } catch (error) {
            // ignore handler errors (see above)
          }
        }
      }
    }
    return this;
  }

  // The local channel never delivers remote bytes; keep feed harmless.
  feed(data) {
    return false;
  }

  close() {
    if (this._closed) return true;
    this._closed = true;
    this._pending.length = 0;
    if (this.engine) this._stopEngine(this.engine);
    return true;
  }

  setAccount(account) {
    this.account = account === undefined || account === null ? '' : String(account);
    return false;
  }

  _stopEngine(engine) {
    try {
      if (engine && typeof engine.stop === 'function') engine.stop();
    } catch (error) {
      // best-effort shutdown
    }
  }

  _flushPending() {
    const pending = this._pending.splice(0);
    for (const [name, args] of pending) {
      try {
        this._call(name, args);
      } catch (error) {
        // queued calls ran before the engine announced readiness
      }
    }
  }

  _call(name, args) {
    const engine = this.engine;
    if (engine && typeof engine[name] === 'function') {
      return engine[name](...args);
    }
    // Not booted yet: replay once the engine is ready, report "not handled" now.
    if (!this.ready && !this._booted && !this._closed && this._pending.length < MAX_PENDING_CALLS) {
      this._pending.push([name, args]);
    }
    return false;
  }
}

for (const name of ENGINE_METHODS) {
  L1Connection.prototype[name] = function (...args) {
    return this._call(name, args);
  };
}

for (const name of NOOP_METHODS) {
  if (name in L1Connection.prototype) continue;
  L1Connection.prototype[name] = function () {
    return false;
  };
}

export default L1Connection;
