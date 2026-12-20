/**
 * Vercel Serverless Function: API Proxy untuk Google Apps Script Web App
 * Menyembunyikan GAS_WEBAPP_URL, menangani CORS, dan mengikuti redirect 302 Google.
 */

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
}

export default async function handler(req, res) {
  setCorsHeaders(res);

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const gasUrl = process.env.GAS_WEBAPP_URL;
  if (!gasUrl || !gasUrl.trim()) {
    return res.status(500).json({
      status: 'error',
      message: 'Environment variable GAS_WEBAPP_URL belum dikonfigurasi di Vercel.'
    });
  }

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({
      status: 'error',
      message: `Method ${req.method} tidak diizinkan. Gunakan GET atau POST.`
    });
  }

  try {
    let targetUrl = gasUrl.trim();
    const fetchOptions = {
      method: req.method,
      redirect: 'follow'
    };

    if (req.method === 'GET') {
      const urlObj = new URL(targetUrl);
      const query = req.query || {};
      Object.keys(query).forEach((key) => {
        const val = query[key];
        if (Array.isArray(val)) {
          val.forEach((v) => urlObj.searchParams.append(key, String(v)));
        } else if (val !== undefined && val !== null) {
          urlObj.searchParams.set(key, String(val));
        }
      });
      targetUrl = urlObj.toString();
    } else {
      const rawBody = typeof req.body === 'string'
        ? req.body
        : JSON.stringify(req.body || {});
      fetchOptions.headers = {
        'Content-Type': 'text/plain;charset=utf-8'
      };
      fetchOptions.body = rawBody;
    }

    const gasResponse = await fetch(targetUrl, fetchOptions);
    const responseText = await gasResponse.text();

    let parsed;
    try {
      parsed = JSON.parse(responseText);
    } catch {
      return res.status(502).json({
        status: 'error',
        message: 'Response dari Google Apps Script bukan JSON valid. Pastikan deployment Web App aktif dan akses disetel ke Anyone.',
        httpStatus: gasResponse.status
      });
    }

    if (!gasResponse.ok) {
      return res.status(gasResponse.status).json({
        status: 'error',
        message: parsed?.message || `Google Apps Script mengembalikan status ${gasResponse.status}.`,
        data: parsed
      });
    }

    return res.status(200).json(parsed);
  } catch (err) {
    return res.status(502).json({
      status: 'error',
      message: err?.message || 'Gagal menghubungi server Google Apps Script.'
    });
  }
}
