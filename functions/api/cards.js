function makeId(len = 8) {
  const chars = 'abcdefghjkmnpqrstuvwxyz23456789';
  let out = '';
  const arr = new Uint8Array(len);
  crypto.getRandomValues(arr);
  for (let i = 0; i < len; i++) out += chars[arr[i] % chars.length];
  return out;
}

export async function onRequestPost(context) {
  try {
    const body = await context.request.json();
    const norm = String(body.code || '').trim().toUpperCase();
    const dev = String(body.deviceId || '').trim();
    if (!norm || !dev) {
      return Response.json({ ok: false, error: '缺少兑换码或设备标识' }, { status: 400 });
    }

    const kv = context.env.XMAS_KV;
    if (!kv) {
      return Response.json({ ok: false, error: '后台尚未绑定 XMAS_KV 数据库' }, { status: 500 });
    }

    const raw = await kv.get(`code:${norm}`);
    if (!raw) {
      return Response.json({ ok: false, error: '兑换码不存在' }, { status: 404 });
    }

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

    // 贺卡保存 90 天；兑换码保持绑定本设备可继续无限生成
    await kv.put(`card:${id}`, JSON.stringify(cardData), { expirationTtl: 60 * 60 * 24 * 90 });
    await kv.put(`code:${norm}`, JSON.stringify({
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
