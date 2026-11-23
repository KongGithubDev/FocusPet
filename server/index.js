import { createApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';

const { server, close } = createApp();

server.listen(PORT, HOST, () => {
  console.log(`\n  🍼 FocusPet กำลังทำงานที่ http://localhost:${PORT}\n  (เครื่องอื่นในวง Wi-Fi เดียวกันใช้ http://<ไอพีเครื่องนี้>:${PORT})\n`);
});

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n${signal} → กำลังปิดเซิร์ฟเวอร์...`);
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    await close();
    process.exit(0);
  });
}

process.on('unhandledRejection', (err) => console.error('[unhandledRejection]', err));
