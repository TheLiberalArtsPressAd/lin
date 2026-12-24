// Overlay replacement for 奇岩版天堂/website/js/link.js
//
// Local virtual channel: Link reaches the open state immediately, never opens
// a socket, never retries and owns no timers. The public surface used by
// main.js (send/ctl/setWorld/setAccount/setAuto/hidden/shown/ack/check/
// resume/close plus the status fields and callbacks) is kept so the shipped
// client can drive the local single-player runtime through the same API.

const TX_HIGH = 262144; // original trim threshold for tx history
const TX_LOW = 131072; // original amount kept after trimming

export class Link {
  constructor(base, token = '') {
    this.base = base;
    this.state = 'open';
    this.token = typeof token === 'string' ? token : '';

    this.grace = 0;
    this.rx = 0;
    this.acked = 0;
    this.tx = [];
    this.txStart = 0;
    this.txTotal = 0;

    const now = performance.now();
    this.alive = now;
    this.beat = now;

    this.awaySec = 0;
    this.away = false;
    this.awayEnd = false;
    this.afkEnd = null;
    this.world = false;
    this.autoOn = false;
    this.age = 0;
    this.wake = 0;
    this.queued = false;

    // One-shot end/status fields the client reads after a server-style reply.
    this.whyN = 0;
    this.bye = false;
    this.dup = false;
    this.limit = null;
    this.auth = null;
    this.maint = false;
    this.full = false;

    // Callbacks: no-op defaults; handlers are read at call time so assigning
    // them right after construction works.
    this.onData = () => {};
    this.onDown = () => {};
    this.onOpen = () => {};
    this.onEnd = () => {};
    this.onQueue = () => {};

    // In-process stand-in for the old socket object: readyState stays 1 so
    // any remaining guard checks pass, and send/close are harmless no-ops.
    this.ws = { readyState: 1, send() {}, close() {} };

    // Never fire onOpen synchronously from the constructor.
    queueMicrotask(() => {
      if (this.state === 'open' && typeof this.onOpen === 'function') {
        this.onOpen();
      }
    });
  }

  get canLimit() {
    return true;
  }

  get canPre() {
    return true;
  }

  get canResume() {
    return !!this.token && this.state === 'down';
  }

  get lag() {
    return this.age;
  }

  get stale() {
    return this.age > 1500 || performance.now() < this.wake;
  }

  // Record outgoing data in the bounded history exactly like the original,
  // but hand nothing to a network: the local runtime is in-process.
  send(data) {
    if (this.state === 'end') return;
    const entry = typeof data === 'string' ? data : toBytes(data);
    this.tx.push(entry);
    this.txTotal += entry.length;
    if (this.txTotal - this.txStart > TX_HIGH) {
      while (this.tx.length > 1 && this.txTotal - this.txStart > TX_LOW) {
        this.txStart += this.tx.shift().length;
      }
    }
  }

  // Control messages are applied locally instead of being serialised out.
  ctl(msg) {
    if (!msg || typeof msg !== 'object' || this.state !== 'open') return;
    switch (msg.t) {
      case 'quit':
        this.close();
        break;
      case 'world':
        this.world = !!msg.on;
        break;
      case 'auto':
        this.autoOn = !!msg.on;
        break;
      case 'hidden':
        this.away = true;
        if (typeof msg.away === 'number') this.awaySec = msg.away;
        break;
      case 'shown':
        this.away = false;
        break;
      case 'ack':
        this.acked = this.rx;
        break;
      case 'afkend': {
        // Server-style {t:'afkend', r:<code>} records the numeric reason.
        // Requests from main's offline-AFK helper ({t:'afkend', a, h}) are
        // accepted and ignored; they never end the link by themselves.
        if (msg.r !== undefined && msg.r !== null) {
          const n = Math.floor(Number(msg.r));
          if (Number.isFinite(n)) this.afkEnd = n;
        }
        break;
      }
      case 'age': {
        this.age = Math.max(0, +msg.ms || 0);
        break;
      }
      default:
        // 'acct', 'vip', 'reg', 'ping' and the like have no local effect.
        break;
    }
  }

  setWorld(on) {
    this.world = !!on;
    this.ctl({ t: 'world', on: this.world });
  }

  setAccount(account) {
    this.ctl({ t: 'acct', a: account });
  }

  setAuto(on) {
    this.autoOn = !!on;
    this.ctl({ t: 'auto', on: this.autoOn });
  }

  hidden(seconds) {
    this.awaySec = seconds;
    this.away = true;
    this.ctl({ t: 'hidden', away: seconds });
  }

  shown() {
    if (this.away) {
      this.away = false;
      this.ctl({ t: 'shown' });
    }
  }

  ack() {
    if (this.rx !== this.acked) {
      this.acked = this.rx;
      this.ctl({ t: 'ack', rx: this.rx });
    }
  }

  // No remote peer to ping; just refresh local liveness.
  check() {
    if (this.state !== 'open') return;
    this.alive = performance.now();
    this.age = 0;
    this.wake = 0;
  }

  resume() {
    // There is no 'down' state locally; resolves true while open.
    return Promise.resolve(this.state === 'open');
  }

  close() {
    if (this.state === 'end') return;
    this.state = 'end';
    this.token = '';
    const ws = this.ws;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch (e) {
        // ignore: the local socket is a harmless stub
      }
    }
  }
}

function toBytes(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (Array.isArray(data)) return Uint8Array.from(data);
  return new Uint8Array(0);
}
