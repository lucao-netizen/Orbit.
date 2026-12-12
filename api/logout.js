const { requireMethod, requireCsrf, clearSessionCookie, destroyServerSession } = require('./_utils');

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!requireMethod(req, res, ['POST'])) return;
  if (!requireCsrf(req, res)) return;
  await destroyServerSession(req);
  res.setHeader('Set-Cookie', clearSessionCookie());
  return res.status(200).json({ ok: true });
};
