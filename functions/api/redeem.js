export async function onRequestPost(context) {
  try {
    const { code, deviceId } = await context.request.json();
    const norm = String(code || '').trim().toUpperCase();
    const dev = String(deviceId || '').trim();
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

    // 首次激活：绑定到当前设备并永久生效
    if (!record.boundDeviceId) {
      await kv.put(`code:${norm}`, JSON.stringify({
        boundDeviceId: dev,
        activatedAt: Date.now(),
        cardCount: record.cardCount || 0
      }));
      return Response.json({ ok: true, bound: true });
    }

    // 已绑定：仅允许同一设备继续通过
    if (record.boundDeviceId === dev) {
      return Response.json({ ok: true, bound: true });
    }

    return Response.json({ ok: false, error: '该兑换码已绑定其他设备，无法在此设备使用' }, { status: 403 });
  } catch (e) {
    return Response.json({ ok: false, error: '校验失败，请重试' }, { status: 500 });
  }
}
