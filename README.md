# SK Performance Analytics (Hybrid Architecture)

Aplikasi analitik kinerja, beban kerja staf, pemantauan SOP, audit data, dan ekspor PDF berbasis **Hybrid Architecture**:

- **Frontend (`frontend/`, `icons/`)**: HTML/CSS/JS statis di-hosting di **Vercel**.
- **Serverless Proxy (`api/proxy.mjs`)**: Vercel Serverless Function untuk menyembunyikan URL Google Apps Script, menangani CORS, dan mengikuti *redirect* `302` Google.
- **Backend & Database (`backend/`)**: Google Apps Script (`Code.gs`) sebagai JSON API murni yang membaca sheet **`Database Kerja`** secara *read-only*.

---

## Struktur Direktori

```text
├── frontend/
│   ├── index.html
│   ├── css/
│   │   └── style.css
│   └── js/
│       └── main.js
├── icons/
│   └── favicon.svg
├── backend/
│   ├── Code.gs
│   └── appsscript.json
├── api/
│   └── proxy.mjs
├── vercel.json
└── README.md
```

---

## 1. Deploy Backend di Google Apps Script

1. Buka Google Spreadsheet yang berisi sheet **`Database Kerja`**.
2. Masuk ke menu **Extensions → Apps Script**.
3. Salin isi `backend/Code.gs` ke editor `Code.gs` Apps Script, dan aktifkan tampilan manifest (`Project Settings → Show "appsscript.json" manifest file in editor`) lalu salin isi `backend/appsscript.json`.
4. Klik **Deploy → New deployment**.
5. Pilih tipe **Web app** dengan pengaturan:
   - **Execute as**: `Me` (*User deploying*)
   - **Who has access**: `Anyone` (wajib agar Vercel Serverless Proxy dapat mengakses endpoint tanpa sesi login Google)
6. Klik **Authorize access** jika diminta, lalu salin **Web app URL** (berakhiran `/exec`).

> **Catatan Penting:** Setiap kali Anda mengubah `backend/Code.gs`, klik **Deploy → Manage deployments → Edit (ikon pensil) → Version: New version → Deploy** agar perubahan aktif pada URL `/exec` yang sama.

---

## 2. Hubungkan Repository GitHub ke Vercel

1. Push seluruh isi repository ini ke GitHub.
2. Buka [Vercel Dashboard](https://vercel.com/dashboard) → klik **Add New… → Project**.
3. Import repository GitHub Anda.
4. Pada pengaturan build:
   - **Framework Preset**: `Other`
   - **Root Directory**: `./`
   - **Build Command** & **Output Directory**: biarkan kosong (ditangani oleh `vercel.json`).
5. Klik **Deploy**.

---

## 3. Tambahkan Environment Variable `GAS_WEBAPP_URL` di Vercel

1. Di dashboard project Vercel, buka tab **Settings → Environment Variables**.
2. Tambahkan variabel baru:
   - **Key**: `GAS_WEBAPP_URL`
   - **Value**: URL Web App `/exec` dari langkah 1 (contoh: `https://script.google.com/macros/s/AKfy.../exec`)
   - **Environment**: centang `Production`, `Preview`, dan `Development`.
3. Simpan, lalu lakukan **Redeploy** pada tab **Deployments** agar variabel terbaca oleh `api/proxy.mjs`.

---

## 4. Pengujian Lokal dengan `vercel dev`

1. Pastikan [Vercel CLI](https://vercel.com/docs/cli) sudah terpasang (`npm i -g vercel`).
2. Buat file `.env.local` di root project (jangan di-commit ke Git):
   ```env
   GAS_WEBAPP_URL=https://script.google.com/macros/s/AKfy.../exec
   ```
3. Jalankan server lokal dari root project:
   ```bash
   vercel dev
   ```
4. Buka URL lokal yang tampil di terminal (umumnya `http://localhost:3000`).
   - Cek health API: `GET http://localhost:3000/api/proxy?action=health`
   - Seluruh request UI otomatis mengarah ke `POST /api/proxy`.
