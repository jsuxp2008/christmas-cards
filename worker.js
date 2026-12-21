function makeId(len = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  return out;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/$/, '');
    const method = request.method.toUpperCase();

    if (method === 'OPTIONS') {
      return new Response(null, { status: 204 });
    }

    // 1. POST /api/redeem -> 首次激活绑定设备；已绑定则仅允许同一设备通过
    if (method === 'POST' && path === '/api/redeem') {
      try {
        const { code, deviceId } = await request.json();
        const norm = String(code || '').trim().toUpperCase();
        const dev = String(deviceId || '').trim();
        if (!norm || !dev) return Response.json({ ok: false, error: '缺少兑换码或设备标识' }, { status: 400 });
        if (!env.XMAS_KV) return Response.json({ ok: false, error: '后台尚未绑定 XMAS_KV 数据库' }, { status: 500 });

        const raw = await env.XMAS_KV.get(`code:${norm}`);
        if (!raw) return Response.json({ ok: false, error: '兑换码不存在' }, { status: 404 });

        const record = JSON.parse(raw);
        if (!record.boundDeviceId) {
          await env.XMAS_KV.put(`code:${norm}`, JSON.stringify({
            boundDeviceId: dev,
            activatedAt: Date.now(),
            cardCount: record.cardCount || 0
          }));
          return Response.json({ ok: true, bound: true });
        }
        if (record.boundDeviceId === dev) {
          return Response.json({ ok: true, bound: true });
        }
        return Response.json({ ok: false, error: '该兑换码已绑定其他设备，无法在此设备使用' }, { status: 403 });
      } catch (e) {
        return Response.json({ ok: false, error: '校验失败，请重试' }, { status: 500 });
      }
    }

    // 2. POST /api/cards -> 校验归属设备后保存专属贺卡（A 可无限次生成发给不同 B）
    if (method === 'POST' && path === '/api/cards') {
      try {
        const body = await request.json();
        const norm = String(body.code || '').trim().toUpperCase();
        const dev = String(body.deviceId || '').trim();
        if (!norm || !dev) return Response.json({ ok: false, error: '缺少兑换码或设备标识' }, { status: 400 });
        if (!env.XMAS_KV) return Response.json({ ok: false, error: '后台尚未绑定 XMAS_KV 数据库' }, { status: 500 });

        const raw = await env.XMAS_KV.get(`code:${norm}`);
        if (!raw) return Response.json({ ok: false, error: '兑换码不存在' }, { status: 404 });

        const record = JSON.parse(raw);
        if (record.boundDeviceId !== dev) {
          return Response.json({ ok: false, error: '该兑换码未绑定当前设备，无权生成贺卡' }, { status: 403 });
        }

        const id = makeId(8);
        const cardData = {
          ownerCode: norm,
          to: String(body.to || '').slice(0, 20),
          from: String(body.from || '').slice(0, 20),
          msg: String(body.msg || '').slice(0, 120),
          style: body.style || 'cinematic',
          vfx: body.vfx || 'spiral',
          gm: body.gm || 'three',
          gs: body.gs || 'red',
          gd: body.gd || {},
          createdAt: Date.now()
        };

        await env.XMAS_KV.put(`card:${id}`, JSON.stringify(cardData), { expirationTtl: 60 * 60 * 24 * 90 });
        await env.XMAS_KV.put(`code:${norm}`, JSON.stringify({
          boundDeviceId: record.boundDeviceId,
          activatedAt: record.activatedAt || Date.now(),
          cardCount: (record.cardCount || 0) + 1,
          lastUsedAt: Date.now()
        }));

        return Response.json({ ok: true, id });
      } catch (e) {
        return Response.json({ ok: false, error: '生成链接失败，请重试' }, { status: 500 });
      }
    }

    // 3. GET /api/card/:id -> 读取 B 收到的专属贺卡
    const match = path.match(/^\/api\/card\/([a-zA-Z0-9_-]+)$/);
    if (method === 'GET' && match) {
      if (!env.XMAS_KV) return Response.json({ ok: false, error: '后台尚未绑定 XMAS_KV 数据库' }, { status: 500 });
      const raw = await env.XMAS_KV.get(`card:${match[1]}`);
      if (!raw) return Response.json({ ok: false, error: '贺卡不存在或已过期' }, { status: 404 });
      return Response.json({ ok: true, card: JSON.parse(raw) });
    }

    // 其余所有请求 -> 交给静态资源目录 ./public/index.html 处理
    return env.ASSETS.fetch(request);
  }
};
