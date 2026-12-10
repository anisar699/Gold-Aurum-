// One Durable Object per user ("u<id>"): it holds the open pages of that user over WebSockets, so a new login
// elsewhere, an expiry change, a password reset or a disable signs the other pages out at once.
//
// Cost on the Workers Free plan: the sockets use the Hibernation API, so an idle object is not running; the
// page's keep-alive "ping" is answered by setWebSocketAutoResponse without waking the object and is not
// billed. A page costs one request when it connects (and again after a network drop); a login costs one.
import { DurableObject } from 'cloudflare:workers';

export class SessionHub extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // the Worker has checked the cookie against D1 and passes the session's token hash: that session is the
  // current one, so any socket of another session still open here is stale and is closed
  async fetch(request) {
    const sid = request.headers.get('x-session');
    if (request.headers.get('Upgrade') !== 'websocket' || !sid) return new Response('expected a WebSocket', { status: 426 });
    // an admin may be signed in on several devices: a new page does not close the others (the Worker says so)
    if (request.headers.get('x-multi') !== '1') this.kick(sid, 'other-device');
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1], [sid]);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  // sign out every open page except those of session `keep` (null: all of them)
  kick(keep, reason) {
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (keep && this.ctx.getTags(ws).includes(keep)) continue;
      try { ws.send(JSON.stringify({ type: 'logout', reason })); } catch {}
      try { ws.close(4001, String(reason).slice(0, 60)); } catch {}
      n++;
    }
    return n;
  }

  // sign out only the pages of session `sid` (an admin signing out on one device)
  end(sid, reason) {
    let n = 0;
    for (const ws of this.ctx.getWebSockets()) {
      if (!this.ctx.getTags(ws).includes(sid)) continue;
      try { ws.send(JSON.stringify({ type: 'logout', reason })); } catch {}
      try { ws.close(4001, String(reason).slice(0, 60)); } catch {}
      n++;
    }
    return n;
  }

  // how many pages of this user are open now (for the admin page)
  open() { return this.ctx.getWebSockets().length; }

  // nothing but pings is expected, and those never reach here
  async webSocketMessage() {}
  async webSocketClose(ws, code) { try { ws.close(code >= 1000 && code < 5000 && code !== 1005 && code !== 1006 && code !== 1015 ? code : 1000, 'bye'); } catch {} }
  async webSocketError(ws) { try { ws.close(1011, 'error'); } catch {} }
}
