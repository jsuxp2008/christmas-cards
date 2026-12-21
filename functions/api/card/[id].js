export async function onRequestGet(context) {
  const id = context.params.id;
  const kv = context.env.XMAS_KV;
  if (!kv) {
    return Response.json({ ok: false, error: '后台尚未绑定 XMAS_KV 数据库' }, { status: 500 });
  }
  const raw = await kv.get(`card:${id}`);
  if (!raw) {
    return Response.json({ ok: false, error: '贺卡不存在或已过期' }, { status: 404 });
  }
  return Response.json({ ok: true, card: JSON.parse(raw) });
}
